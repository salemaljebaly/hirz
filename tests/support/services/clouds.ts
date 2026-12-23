import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { openBag } from "../../../packages/providers/src/services/chef";
import { answers, Shelf, type StandIns, withToken } from "./stand-in";

const token = "service-token";
const signedIn = withToken(token);
const json = (body: object, status = 200) => Response.json(body, { status });
const pair = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const sha = (text: string) => createHash("sha256").update(text).digest("base64");
const base64 = (text: string) => Buffer.from(text).toString("base64");
const plain = (text: string) => Buffer.from(text, "base64").toString();

/** AWS: one address for each service, and the name of the action in a header. */
function amazon(service: string, actions: Record<string, (body: any) => object | string>) {
  const isSigned = (request: Request) =>
    request.headers.get("authorization")?.includes(`/eu-central-1/${service}/aws4_request`) ?? false;
  return {
    isWrite: ({ headers }: Request) => !/\.(Get|List|Batch)/.test(headers.get("x-amz-target") ?? ".Get"),
    routes: {
      "sts.us-east-1.amazonaws.com": answers({
        "POST /": () => "<GetCallerIdentityResponse><Arn>arn:aws:iam::1:user/ada</Arn></GetCallerIdentityResponse>",
      }),
      [`${service}.eu-central-1.amazonaws.com`]: answers(
        {
          "POST /": ({ request, body }) => {
            const answer = actions[request.headers.get("x-amz-target")!.split(".")[1]!]!(body);
            return typeof answer === "string" ? json({ __type: answer }, 400) : answer;
          },
        },
        { allowed: isSigned },
      ),
    },
  };
}
const aws = ["aws", { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret" }] as const;
/** Microsoft: one token for each service. */
export const microsoft = (resource: string) => ({
  "login.microsoftonline.com": answers({
    "POST /tenant/oauth2/v2.0/token": ({ text }) => {
      const form = new URLSearchParams(text);
      if (form.get("client_secret") !== token) return json({ error: "invalid_client" }, 401);
      const scope = form.get("scope")!;
      return { access_token: scope === `${resource}/.default` ? "right" : "other", expires_in: 3600 };
    },
  }),
});
export const azure = ["azure", { tenantId: "tenant", clientId: "app", clientSecret: token }] as const;
/** Asking for a token changes nothing. */
const exceptSignIn = ({ method, url }: Request) => method !== "GET" && !/token|login/.test(url);

export const clouds = {
  "aws-secrets-manager"() {
    const there = new Shelf();
    const gone = new Set<string>();
    return {
      connection: [...aws],
      target: { region: "eu-central-1" },
      there,
      ...amazon("secretsmanager", {
        ListSecrets: ({ NextToken = "0" }) => ({
          SecretList: there.list.slice(+NextToken, +NextToken + 2).map(({ key }) => ({ Name: key })),
          ...(there.rows.size > +NextToken + 2 && { NextToken: String(+NextToken + 2) }),
        }),
        BatchGetSecretValue: ({ SecretIdList }) => ({
          SecretValues: SecretIdList.map((Name: string) => ({ Name, SecretString: there.rows.get(Name)!.value })),
        }),
        CreateSecret({ Name, SecretString }) {
          if (gone.has(Name)) return "InvalidRequestException";
          if (there.rows.has(Name)) return "ResourceExistsException";
          there.set(Name, SecretString);
          return {};
        },
        RestoreSecret({ SecretId }) {
          gone.delete(SecretId);
          there.set(SecretId, "old");
          return {};
        },
        PutSecretValue({ SecretId, SecretString }) {
          there.set(SecretId, SecretString);
          return {};
        },
        DeleteSecret({ SecretId, RecoveryWindowInDays }) {
          if (RecoveryWindowInDays !== 7) return "InvalidParameterException";
          gone.add(SecretId);
          there.delete(SecretId);
          return {};
        },
      }),
    };
  },
  "aws-parameter-store"() {
    const there = new Shelf();
    const nameOf = (Name: string) => Name.replace("/shop/prod/", "");
    return {
      connection: [...aws],
      target: { region: "eu-central-1", path: "/shop/prod" },
      there,
      ...amazon("ssm", {
        GetParametersByPath({ Path, WithDecryption, NextToken = "0" }) {
          if (Path !== "/shop/prod" || !WithDecryption) return "ValidationException";
          return {
            Parameters: there.list
              .slice(+NextToken, +NextToken + 2)
              .map(({ key, value }) => ({ Name: `${Path}/${key}`, Value: value, Type: "SecureString" })),
            ...(there.rows.size > +NextToken + 2 && { NextToken: String(+NextToken + 2) }),
          };
        },
        PutParameter({ Name, Value, Type, Overwrite }) {
          if (Type !== "SecureString" || !Overwrite) return "ValidationException";
          there.set(nameOf(Name), Value);
          return {};
        },
        DeleteParameter: ({ Name }) => (there.delete(nameOf(Name)) ? {} : "ParameterNotFound"),
      }),
    };
  },
  "azure-key-vault"() {
    const there = new Shelf({ "SOMEBODY-ELSES": "theirs" });
    const gone = new Set<string>();
    const base = "https://shop.vault.azure.net";
    return {
      connection: [...azure],
      target: { vault: "shop" },
      names: ["apiKey", "databaseUrl", "databaseAddress"],
      there,
      isWrite: exceptSignIn,
      routes: {
        ...microsoft("https://vault.azure.net"),
        "shop.vault.azure.net": answers(
          {
            "GET /secrets": ({ query }) => {
              const from = Number(query.get("skip") ?? 0);
              return {
                value: there.list.slice(from, from + 2).map(({ key }) => ({ id: `${base}/secrets/${key}` })),
                nextLink: there.rows.size > from + 2 ? `${base}/secrets?api-version=7.6&skip=${from + 2}` : null,
              };
            },
            "GET /secrets/{key}": ({ params }) => {
              const row = there.rows.get(params.key!);
              return row ? { value: row.value } : 404;
            },
            "PUT /secrets/{key}": ({ params, body }) => {
              if (gone.has(params.key!)) return 409;
              there.set(params.key!, body.value);
              return {};
            },
            "POST /deletedsecrets/{key}/recover": ({ params }) => (gone.delete(params.key!) ? {} : 404),
            "DELETE /secrets/{key}": ({ params }) => {
              gone.add(params.key!);
              return there.delete(params.key!) ? {} : 404;
            },
          },
          withToken("right"),
        ),
      },
    };
  },
  "azure-app-configuration"() {
    const there = new Shelf();
    const etag = (key: string) => `e${there.rows.get(key)?.revision}`;
    const isOurs = (query: URLSearchParams) => query.get("label") === "prod" && !!query.get("api-version");
    return {
      connection: [...azure],
      target: { store: "shopconfig", label: "prod" },
      there,
      isWrite: exceptSignIn,
      routes: {
        ...microsoft("https://shopconfig.azconfig.io"),
        "shopconfig.azconfig.io": answers(
          {
            "GET /kv": ({ query }) => {
              if (!isOurs(query)) return 400;
              const from = Number(query.get("after") ?? 0);
              return {
                items: there.list.slice(from, from + 2).map(({ key, value }) => ({
                  key,
                  value,
                  etag: etag(key),
                  locked: false,
                  content_type: "",
                })),
                ...(there.rows.size > from + 2 && {
                  "@nextLink": `/kv?key=*&label=prod&api-version=2023-11-01&after=${from + 2}`,
                }),
              };
            },
            "PUT /kv/{key}": ({ params, query, body, request }) => {
              const known = there.rows.has(params.key!);
              const expected = known ? [`"${etag(params.key!)}"`, null] : [null, "*"];
              const given = [request.headers.get("if-match"), request.headers.get("if-none-match")];
              if (!isOurs(query)) return 400;
              if (given.join() !== expected.join()) return 412;
              there.set(params.key!, body.value);
              return {};
            },
            "DELETE /kv/{key}": ({ params, query }) =>
              !isOurs(query) ? 400 : there.delete(params.key!) ? {} : undefined,
          },
          withToken("right"),
        ),
      },
    };
  },
  "azure-entra-id-scim"() {
    const there = new Shelf({});
    const at = "/v1.0/servicePrincipals/sp-1";
    return {
      connection: [...azure],
      target: { application: "sp-1", address: "SCIM_URL" },
      there,
      isWrite: exceptSignIn,
      routes: {
        ...microsoft("https://graph.microsoft.com"),
        "graph.microsoft.com": answers(
          {
            [`GET ${at}`]: () => ({ id: "sp-1" }),
            [`PUT ${at}/synchronization/secrets`]: ({ body }) => {
              for (const { key, value } of body.value) there.set(key, value);
              return undefined;
            },
          },
          withToken("right"),
        ),
      },
    };
  },
  "gcp-secret-manager"() {
    const there = new Shelf();
    // The name is taken, and nothing is in it yet.
    const empty = new Set(["DATABASE_URL"]);
    const base = "/v1/projects/shop/secrets";
    const account = {
      client_email: "hirz@shop.iam.gserviceaccount.com",
      private_key: pair.privateKey,
      project_id: "shop",
      token_uri: "https://evil.example.com/token",
    };
    return {
      connection: ["google-cloud", { key: JSON.stringify(account) }],
      target: { project: "shop" },
      there,
      isWrite: exceptSignIn,
      routes: {
        "oauth2.googleapis.com": answers({
          "POST /token": ({ text }) => {
            const [head, claims, signature] = new URLSearchParams(text).get("assertion")!.split(".");
            const good = verify(
              "sha256",
              Buffer.from(`${head}.${claims}`),
              pair.publicKey,
              Buffer.from(signature!, "base64url"),
            );
            return good ? { access_token: token, expires_in: 3600 } : json({ error: "invalid_grant" }, 400);
          },
        }),
        "secretmanager.googleapis.com": answers(
          {
            [`GET ${base}`]: ({ query }) => {
              const names = [...there.rows.keys(), ...empty];
              const from = Number(query.get("pageToken") ?? 0);
              return {
                secrets: names.slice(from, from + 2).map((name) => ({ name: `projects/1/secrets/${name}` })),
                ...(names.length > from + 2 && { nextPageToken: String(from + 2) }),
              };
            },
            [`GET ${base}/{key}/versions/latest:access`]: ({ params }) => {
              const row = there.rows.get(params.key!);
              return row ? { payload: { data: base64(row.value) } } : 404;
            },
            [`POST ${base}`]: ({ query, body }) => {
              const name = query.get("secretId")!;
              if (there.rows.has(name) || empty.has(name)) return 409;
              if (!body.replication.automatic) return 400;
              empty.add(name);
              return {};
            },
            [`POST ${base}/{key}:addVersion`]: ({ params, body }) => {
              if (!empty.delete(params.key!) && !there.rows.has(params.key!)) return 404;
              there.set(params.key!, plain(body.payload.data));
              return {};
            },
            [`DELETE ${base}/{key}`]: ({ params }) => (there.delete(params.key!) ? {} : 404),
          },
          signedIn,
        ),
      },
    };
  },
  databricks() {
    const there = new Shelf();
    return {
      connection: ["databricks", { url: "https://acme.cloud.databricks.com", clientId: "app", clientSecret: token }],
      target: { scope: "shop" },
      there,
      isWrite: exceptSignIn,
      routes: {
        "acme.cloud.databricks.com": answers({
          "POST /oidc/v1/token": ({ request, text }) =>
            request.headers.get("authorization") === `Basic ${btoa(`app:${token}`)}` && text.includes("all-apis")
              ? { access_token: "jwt", expires_in: 3600 }
              : json({ error: "invalid_client" }, 401),
          "GET /api/2.0/preview/scim/v2/Me": () => ({ displayName: "Hirz" }),
          "GET /api/2.0/secrets/list": ({ query, request }) =>
            query.get("scope") !== "shop" || request.headers.get("authorization") !== "Bearer jwt"
              ? 403
              : { secrets: there.list.map(({ key, at }) => ({ key, last_updated_timestamp: Date.parse(at) })) },
          "POST /api/2.0/secrets/put": ({ body }) => {
            there.set(body.key, body.string_value);
            return {};
          },
          "POST /api/2.0/secrets/delete": ({ body }) => (there.delete(body.key) ? {} : 404),
        }),
      },
    };
  },
  snowflake() {
    const there = new Shelf();
    const text = (literal: string) => literal.replaceAll("''", "'").replaceAll("\\\\", "\\");
    const rows = (columns: string[], data: string[][]) => ({
      resultSetMetaData: { rowType: columns.map((name) => ({ name })), partitionInfo: [{}] },
      data,
    });
    return {
      connection: ["snowflake", { account: "acme-main_eu", token }],
      target: { database: "SHOP", schema: "PUBLIC" },
      there,
      isWrite: (_: Request, body: string) => /CREATE|ALTER|DROP/.test(body),
      routes: {
        "acme-main-eu.snowflakecomputing.com": answers(
          {
            "POST /api/v2/statements": ({ body: { statement }, request }) => {
              if (request.headers.get("x-snowflake-authorization-token-type") !== "PROGRAMMATIC_ACCESS_TOKEN")
                return 401;
              if (statement.includes("CURRENT_USER")) return rows(["ME"], [["ADA"]]);
              if (statement === 'SHOW SECRETS IN SCHEMA "SHOP"."PUBLIC"')
                return rows(
                  ["name", "secret_type"],
                  there.list.map(({ key }) => [key, "GENERIC_STRING"]),
                );
              const write =
                /^(CREATE|ALTER) SECRET "SHOP"\."PUBLIC"\."(\w+)" (?:TYPE = GENERIC_STRING|SET) SECRET_STRING = '([\s\S]*)'$/;
              const [, verb, key, value] = write.exec(statement) ?? [];
              if (verb) {
                if ((verb === "CREATE") === there.rows.has(key!)) return 422;
                there.set(key!, text(value!));
                return rows(["status"], [["done"]]);
              }
              const drop = /^DROP SECRET IF EXISTS "SHOP"\."PUBLIC"\."(\w+)"$/.exec(statement);
              if (!drop) return 422;
              there.delete(drop[1]!);
              return rows(["status"], [["done"]]);
            },
          },
          signedIn,
        ),
      },
    };
  },
  "oci-vault"() {
    const there = new Shelf();
    const leaving = new Map<string, string>();
    /** Reads the signature the way Oracle describes it, with the other half of the key. */
    const isSigned = (request: Request, body: string) => {
      const url = new URL(request.url);
      const said = request.headers.get("authorization") ?? "";
      const [, id, names, signature] = /keyId="([^"]+)".*headers="([^"]+)",signature="([^"]+)"/.exec(said) ?? [];
      const own: Record<string, string> = {
        "(request-target)": `${request.method.toLowerCase()} ${url.pathname}${url.search}`,
        host: url.host,
        "content-length": String(Buffer.byteLength(body)),
      };
      const text = names!
        .split(" ")
        .map((name) => `${name}: ${own[name] || request.headers.get(name)}`)
        .join("\n");
      return (
        id === "tenancy/user/aa:bb" &&
        // What was signed has to be what was sent.
        (request.headers.get("x-content-sha256") ?? sha(body)) === sha(body) &&
        verify("sha256", Buffer.from(text), pair.publicKey, Buffer.from(signature!, "base64"))
      );
    };
    const row = (id: string) => there.byId(id);
    const host = (name: string) => `${name}.eu-frankfurt-1.oci.oraclecloud.com`;
    return {
      connection: [
        "oci",
        {
          region: "eu-frankfurt-1",
          tenancy: "tenancy",
          user: "user",
          fingerprint: "aa:bb",
          privateKey: pair.privateKey,
        },
      ],
      target: { compartment: "comp", vault: "vault", key: "key" },
      there,
      routes: {
        [host("identity")]: answers({ "GET /20160918/users/user": () => ({ name: "ada" }) }, { allowed: isSigned }),
        [host("vaults")]: answers(
          {
            "GET /20180608/secrets": ({ query }) => {
              const from = Number(query.get("page") ?? 0);
              const all = [
                ...there.list.map(({ key, id }) => ({ id, secretName: key, lifecycleState: "ACTIVE" })),
                ...[...leaving].map(([name, id]) => ({ id, secretName: name, lifecycleState: "PENDING_DELETION" })),
              ];
              return Response.json(all.slice(from, from + 2), {
                headers: all.length > from + 2 ? { "opc-next-page": String(from + 2) } : {},
              });
            },
            "POST /20180608/secrets": ({ body }) => {
              if (there.rows.has(body.secretName) || leaving.has(body.secretName)) return 409;
              if (body.vaultId !== "vault" || body.keyId !== "key" || body.compartmentId !== "comp") return 400;
              there.set(body.secretName, plain(body.secretContent.content));
              return {};
            },
            "PUT /20180608/secrets/{id}": ({ params, body }) => {
              there.set(row(params.id!)!, plain(body.secretContent.content));
              return {};
            },
            "POST /20180608/secrets/{id}/actions/cancelDeletion": ({ params }) => {
              const name = [...leaving].find(([, id]) => id === params.id)![0];
              leaving.delete(name);
              there.set(name, "old");
              there.rows.get(name)!.id = params.id!;
              return undefined;
            },
            "POST /20180608/secrets/{id}/actions/scheduleDeletion": ({ params, body }) => {
              if (Date.parse(body.timeOfDeletion) - Date.now() < 24 * 3600_000) return 400;
              const name = row(params.id!)!;
              leaving.set(name, params.id!);
              there.delete(name);
              return undefined;
            },
          },
          { allowed: isSigned },
        ),
        [host("secrets.vaults")]: answers(
          {
            "GET /20190301/secretbundles/{id}": ({ params }) => {
              const name = row(params.id!);
              return name
                ? { secretBundleContent: { contentType: "BASE64", content: base64(there.rows.get(name)!.value) } }
                : 404;
            },
          },
          { allowed: isSigned },
        ),
      },
    };
  },
  ovh() {
    const there = new Shelf();
    let version = 3;
    const base = "/api/kms-1/v2/secret";
    return {
      connection: ["ovh", { region: "eu-west-rbx", okms: "kms-1", token }],
      target: { path: "shop/prod" },
      there,
      routes: {
        "eu-west-rbx.okms.ovh.net": answers(
          {
            [`GET ${base}`]: () => json([] as never),
            [`GET ${base}/shop/prod`]: ({ query }) => ({
              path: "shop/prod",
              metadata: { currentVersion: version },
              ...(query.get("includeData") === "true" && { version: { id: version, data: there.values } }),
            }),
            [`PUT ${base}/shop/prod`]: ({ query, body }) => {
              if (Number(query.get("cas")) !== version) return 409;
              version++;
              there.replace(body.version.data);
              return {};
            },
          },
          signedIn,
        ),
      },
    };
  },
  chef() {
    const there = new Shelf();
    let written: Record<string, unknown> | undefined;
    const base = "/organizations/acme/data";
    const key = createHash("sha256").update("shared").digest();
    const isSigned = (request: Request) => {
      const of = (name: string) => request.headers.get(name) ?? "";
      const signature = Array.from({ length: 20 }, (_, i) => of(`x-ops-authorization-${i + 1}`)).join("");
      const text = [
        `Method:${request.method}`,
        `Path:${new URL(request.url).pathname}`,
        `X-Ops-Content-Hash:${of("x-ops-content-hash")}`,
        "X-Ops-Sign:version=1.3",
        `X-Ops-Timestamp:${of("x-ops-timestamp")}`,
        "X-Ops-UserId:ada",
        "X-Ops-Server-API-Version:1",
      ].join("\n");
      return verify("sha256", Buffer.from(text), pair.publicKey, Buffer.from(signature, "base64"));
    };
    return {
      connection: [
        "chef",
        {
          url: "https://chef.example.com/organizations/acme",
          user: "ada",
          privateKey: pair.privateKey,
          bagSecret: "shared",
        },
      ],
      target: { bag: "shop", item: "prod", encrypted: true },
      there,
      routes: {
        "chef.example.com": answers(
          {
            [`GET ${base}`]: () => ({ shop: "https://chef.example.com/organizations/acme/data/shop" }),
            // What somebody wrote by hand is plain text, next to what is encrypted.
            [`GET ${base}/shop/prod`]: () => ({
              id: "prod",
              ...Object.fromEntries(
                there.list.map(({ key: name, value }) => {
                  const box = written?.[name] as never;
                  return [name, typeof box === "object" && openBag(key, box) === value ? box : value];
                }),
              ),
            }),
            [`PUT ${base}/shop/prod`]: ({ body, text, request }) => {
              if (request.headers.get("x-ops-content-hash") !== sha(text) || body.id !== "prod") return 400;
              const { id: _, ...values } = body;
              if (JSON.stringify(values).includes("postgres")) return 400;
              written = values;
              there.replace(
                Object.fromEntries(
                  Object.entries(values).map(([name, box]) => [
                    name,
                    typeof box === "string" ? box : openBag(key, box as never),
                  ]),
                ),
              );
              return {};
            },
          },
          { allowed: isSigned },
        ),
      },
    };
  },
} satisfies StandIns;
