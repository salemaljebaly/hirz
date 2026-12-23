import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  sign,
  verify,
  X509Certificate,
} from "node:crypto";
import type { ConnectionKind, DynamicKind, RotationKind } from "@hirz/contracts";
import { CompactEncrypt, importSPKI } from "jose";
import type { Route } from "../clouds";
import { answers } from "./stand-in";

type Fields = Record<string, string>;
/** A service that gives out credentials. It behaves as its documentation says, and knows which of them work now. */
export type KeyService = {
  connection: [ConnectionKind, Record<string, unknown>];
  rotation?: { kind: RotationKind; settings: Record<string, unknown> };
  dynamic?: { kind: DynamicKind; settings: Record<string, unknown> };
  routes: Record<string, Route>;
  isWrite?: (request: Request, body: string) => boolean;
  /** Whether this credential would be let in now. */
  works(fields: Fields): boolean;
  /** How many credentials of ours are there. */
  count(): number;
  /** What the people have to do by hand after the first rotation, where there is only room for two. */
  makeRoom?(): void;
  /** What a dynamic credential may be, beyond that it works. */
  checks?(fields: Fields): void;
};

const random = (prefix = "") => prefix + crypto.randomUUID().replaceAll("-", "");
const bearerOf = (request: Request) => request.headers.get("authorization")?.replace(/^\S+ /, "") ?? "";
const basicOf = (request: Request) => {
  const [user = "", ...rest] = atob(bearerOf(request)).split(":");
  return { user: decodeURIComponent(user), password: decodeURIComponent(rest.join(":")) };
};
const json = (body: object, status: number) => Response.json(body, { status });
const pair = () =>
  generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
const cacheRefusal = () => new Response("<E><Error><Code>InvalidUserGroupState</Code></Error></E>", { status: 400 });
/** The users of a cache at AWS. They work once they are in the group, and the group needs a moment after each change. */
function cacheUsers() {
  const users = new Map<string, { password: string; rule: string }>();
  const members = new Set<string>(["default"]);
  let changing = 0;
  return {
    members,
    state: () => (changing-- > 0 ? "modifying" : "active"),
    add: (name: string, password: string, rule: string) => users.set(name, { password, rule }),
    join(name: string) {
      if (changing > 0) return false;
      changing = 1;
      members.add(name);
      return true;
    },
    delete(name: string) {
      members.delete(name);
      changing = 1;
      return users.delete(name);
    },
    service: {
      connection: ["aws", { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret", region: "eu-west-1" }] as [
        "aws",
        object & Record<string, unknown>,
      ],
      routes: {
        "sts.eu-west-1.amazonaws.com": answers({ "POST /": () => "<R><Arn>arn:aws:iam::1:user/ada</Arn></R>" }),
      },
      works: ({ username = "", password }: Fields) =>
        members.has(username) && users.get(username)?.password === password,
      count: () => users.size,
    },
  };
}
const signIns = /\/token$|introspect|validate/;
const notSignIn = (request: Request) => request.method !== "GET" && !signIns.test(new URL(request.url).pathname);

type Key<T> = { id: string; name: string; secret: string } & T;
/** Keys of a service, each with a name and a value that only shows once. */
class Keys<T extends object = object> {
  all: Key<T>[] = [];
  add(name: string, secret: string, more = {} as T): Key<T> {
    const key = { id: random("id"), name, secret, ...more };
    this.all.push(key);
    return key;
  }
  has = (secret: string | undefined) => !!secret && this.all.some((one) => one.secret === secret);
  get = (id: unknown) => this.all.find((one) => one.id === String(id));
  /** What a service answers when it is told to delete something. */
  delete = (id: unknown): object | number => {
    const there = this.get(id);
    this.all = this.all.filter((one) => one !== there);
    return there ? {} : 404;
  };
}
/** Tokens that a client gets for its secret, and that work for a while. */
class Sessions {
  #tokens = new Set<string>();
  open(more: object = {}) {
    const access_token = random("session");
    this.#tokens.add(access_token);
    return { access_token, token_type: "Bearer", expires_in: 3600, ...more };
  }
  has = (token: string) => this.#tokens.has(token);
}

export const credentialServices = {
  fireworks() {
    const keys = new Keys();
    const master = random("fw_");
    const at = "/v1/accounts/acme/users/robot/apiKeys";
    return {
      connection: ["fireworks", { account: "acme", apiKey: master }],
      rotation: { kind: "fireworks-api-key", settings: { user: "robot" } },
      routes: {
        "api.fireworks.ai": answers(
          {
            "GET /v1/accounts/acme": () => ({ displayName: "Acme" }),
            [`GET ${at}`]: () => ({ apiKeys: keys.all.map(({ id, name }) => ({ keyId: id, displayName: name })) }),
            [`POST ${at}`]: ({ body }) => {
              const { id, name, secret } = keys.add(body.apiKey.displayName, random("fw_"));
              return { keyId: id, displayName: name, key: secret };
            },
            [`POST ${at}:delete`]: ({ body }) => keys.delete(body.keyId),
          },
          { allowed: (request) => bearerOf(request) === master || keys.has(bearerOf(request)) },
        ),
      },
      works: ({ apiKey }) => keys.has(apiKey),
      count: () => keys.all.length,
    };
  },
  auth0() {
    const sessions = new Sessions();
    const apps = new Map([
      ["own", "own-secret"],
      ["shop-1", "typed-by-hand"],
      ["shop-2", "typed-by-hand"],
    ]);
    const signIn = answers({
      "POST /oauth/token": ({ body }) => {
        if (body.audience !== "https://acme.eu.auth0.com/api/v2/") return json({ error: "access_denied" }, 403);
        if (apps.get(body.client_id) !== body.client_secret) return json({ error: "access_denied" }, 401);
        if (body.client_id !== "own") return json({ error: "unauthorized_client" }, 403);
        return sessions.open({ expires_in: 86_400 });
      },
    });
    const api = answers(
      {
        "GET /api/v2/clients": () => [...apps.keys()].map((client_id) => ({ client_id, name: `App ${client_id}` })),
        "PATCH /api/v2/clients/{id}": ({ params, body }) => {
          if (!apps.has(params.id!)) return 404;
          apps.set(params.id!, body.client_secret);
          return { client_id: params.id };
        },
      },
      { allowed: (request) => sessions.has(bearerOf(request)) },
    );
    return {
      connection: ["auth0", { domain: "acme.eu.auth0.com", clientId: "own", clientSecret: "own-secret" }],
      rotation: { kind: "auth0-client-secret", settings: { accounts: ["shop-1", "shop-2"] } },
      isWrite: notSignIn,
      routes: {
        "acme.eu.auth0.com": (request) => (request.url.endsWith("/oauth/token") ? signIn(request) : api(request)),
      },
      works: ({ clientId = "", clientSecret }) => apps.get(clientId) === clientSecret,
      count: () => 0,
    };
  },
  azure() {
    const own = random();
    const secrets = new Keys<{ until: number }>();
    secrets.add("by hand", random(), { until: Date.now() + 1e12 });
    const sessions = new Sessions();
    const at = "/v1.0/applications/object-1";
    const mine = () => secrets.all.filter(({ name }) => name !== "by hand");
    const works = ({ clientId, clientSecret }: Fields) =>
      clientId === "app-1" && secrets.all.some((one) => one.secret === clientSecret && one.until > Date.now());
    return {
      connection: ["azure", { tenantId: "tenant", clientId: "boss", clientSecret: own }],
      rotation: { kind: "azure-client-secret", settings: { app: "object-1" } },
      dynamic: { kind: "azure-entra-id", settings: { app: "object-1" } },
      isWrite: notSignIn,
      routes: {
        "login.microsoftonline.com": answers({
          "POST /tenant/oauth2/v2.0/token": ({ text }) => {
            const { client_id = "", client_secret = "", scope } = Object.fromEntries(new URLSearchParams(text));
            if (scope !== "https://graph.microsoft.com/.default") return json({ error: "invalid_scope" }, 400);
            const good =
              client_id === "boss"
                ? client_secret === own
                : works({ clientId: client_id, clientSecret: client_secret });
            return good ? sessions.open() : json({ error: "invalid_client" }, 401);
          },
        }),
        "graph.microsoft.com": answers(
          {
            "GET /v1.0/applications": () => ({ value: [{ id: "object-1", displayName: "Shop" }] }),
            [`GET ${at}`]: () => ({
              appId: "app-1",
              passwordCredentials: secrets.all.map(({ id, name }) => ({
                keyId: id,
                displayName: name,
                secretText: null,
              })),
            }),
            [`POST ${at}/addPassword`]: ({ body: { passwordCredential } }) => {
              const until = Date.parse(passwordCredential.endDateTime);
              const { id, name, secret } = secrets.add(passwordCredential.displayName, random(), { until });
              return { keyId: id, displayName: name, secretText: secret };
            },
            [`POST ${at}/removePassword`]: ({ body }) =>
              secrets.delete(body.keyId) === 404
                ? json({ error: { code: "Request_BadRequest", message: "No password credential found" } }, 400)
                : null,
          },
          { allowed: (request) => sessions.has(bearerOf(request)) },
        ),
      },
      works,
      count: () => mine().length,
    };
  },
  google() {
    const [own, email] = [pair(), "hirz@shop.iam.gserviceaccount.com"];
    const account = "robot@shop.iam.gserviceaccount.com";
    const keys = new Map<string, { publicKey: KeyObject; pem: string; until: number }>();
    const sessions = new Sessions();
    const at = `/v1/projects/-/serviceAccounts/${encodeURIComponent(account)}`;
    const name = (id: string) => `projects/shop/serviceAccounts/${account}/keys/${id}`;
    const signed = (assertion: string) => {
      const [head = "", claims = "", signature = ""] = assertion.split(".");
      const { iss, aud } = JSON.parse(Buffer.from(claims, "base64url").toString());
      if (aud !== "https://oauth2.googleapis.com/token") return false;
      const known =
        iss === email
          ? [own.publicKey]
          : iss === account
            ? [...keys.values()].filter(({ until }) => until > Date.now()).map(({ publicKey }) => publicKey)
            : [];
      const text = Buffer.from(`${head}.${claims}`);
      return known.some((key) => verify("sha256", text, key, Buffer.from(signature, "base64url")));
    };
    const key = { type: "service_account", project_id: "shop", client_email: email, private_key: own.privateKey };
    return {
      connection: ["google-cloud", { key: JSON.stringify(key) }],
      rotation: { kind: "gcp-service-account-key", settings: { account } },
      dynamic: { kind: "gcp-iam", settings: { account, gives: "key" } },
      isWrite: notSignIn,
      routes: {
        "oauth2.googleapis.com": answers({
          "POST /token": ({ text }) =>
            signed(new URLSearchParams(text).get("assertion")!)
              ? sessions.open()
              : json({ error: "invalid_grant" }, 400),
        }),
        "iam.googleapis.com": answers(
          {
            "GET /v1/projects/shop/serviceAccounts": () => ({ accounts: [{ email: account, displayName: "Robot" }] }),
            [`GET ${at}`]: () => ({ email: account, projectId: "shop", uniqueId: "1234" }),
            [`GET ${at}/keys`]: () => ({
              keys: [...keys.keys()].map((id) => ({ name: name(id), keyType: "USER_MANAGED" })),
            }),
            [`POST ${at}/keys:upload`]: ({ body }) => {
              const pem = Buffer.from(body.publicKeyData, "base64").toString();
              const { publicKey, validTo } = new X509Certificate(pem);
              const id = random();
              keys.set(id, { publicKey, pem, until: Date.parse(validTo) });
              return { name: name(id) };
            },
            [`GET /v1/projects/shop/serviceAccounts/${account}/keys/{id}`]: ({ params }) => {
              const one = keys.get(params.id!);
              return one ? { name: name(params.id!), publicKeyData: btoa(one.pem) } : 404;
            },
            [`DELETE /v1/projects/shop/serviceAccounts/${account}/keys/{id}`]: ({ params }) =>
              keys.delete(params.id!) ? {} : 404,
          },
          { allowed: (request) => sessions.has(bearerOf(request)) },
        ),
        "iamcredentials.googleapis.com": answers(
          {
            [`POST ${at}:generateAccessToken`]: ({ body }) => ({
              accessToken: random("ya29."),
              expireTime: new Date(Date.now() + Number.parseInt(body.lifetime, 10) * 1000).toISOString(),
            }),
          },
          { allowed: (request) => sessions.has(bearerOf(request)) },
        ),
      },
      works({ key = "{}" }) {
        const { private_key } = JSON.parse(key);
        const text = Buffer.from("proof");
        const signature = private_key && sign("sha256", text, private_key);
        return [...keys.values()].some(
          (one) => one.until > Date.now() && verify("sha256", text, one.publicKey, signature),
        );
      },
      count: () => keys.size,
    };
  },
  elasticache() {
    const cache = cacheUsers();
    const group = (state: string) =>
      `<R><UserGroups><member><UserIds>${[...cache.members].map((id) => `<member>${id}</member>`).join("")}</UserIds><Status>${state}</Status></member></UserGroups></R>`;
    const actions: Record<string, (given: URLSearchParams) => string | Response> = {
      DescribeUserGroups: () => group(cache.state()),
      CreateUser: (given) => {
        cache.add(given.get("UserName")!, given.get("Passwords.member.1")!, given.get("AccessString")!);
        return "<R/>";
      },
      ModifyUserGroup: (given) => (cache.join(given.get("UserIdsToAdd.member.1")!) ? "<R/>" : cacheRefusal()),
      DeleteUser: (given) =>
        cache.delete(given.get("UserId")!)
          ? "<R/>"
          : new Response("<E><Error><Code>UserNotFound</Code></Error></E>", { status: 404 }),
    };
    return {
      ...cache.service,
      dynamic: { kind: "aws-elasticache", settings: { group: "shop" } },
      isWrite: (_, body) => /Action=(Create|Modify|Delete)/.test(body),
      routes: {
        ...cache.service.routes,
        "elasticache.eu-west-1.amazonaws.com": answers({
          "POST /": ({ text }) => {
            const given = new URLSearchParams(text);
            return actions[given.get("Action")!]!(given);
          },
        }),
      },
    };
  },
  memorydb() {
    const cache = cacheUsers();
    const refused = (code: string) => json({ __type: code }, 400);
    const actions: Record<string, (body: any) => object> = {
      DescribeACLs: () => ({ ACLs: [{ Name: "shop", Status: cache.state(), UserNames: [...cache.members] }] }),
      CreateUser({ UserName, AccessString, AuthenticationMode }) {
        cache.add(UserName, AuthenticationMode.Passwords[0], AccessString);
        return {};
      },
      UpdateACL: ({ UserNamesToAdd: [name] }) => (cache.join(name) ? {} : refused("InvalidACLStateFault")),
      DeleteUser: ({ UserName }) => (cache.delete(UserName) ? {} : refused("UserNotFoundFault")),
    };
    const actionOf = ({ headers }: Request) => headers.get("x-amz-target")?.split(".")[1] ?? "";
    return {
      ...cache.service,
      dynamic: { kind: "aws-memorydb", settings: { acl: "shop" } },
      isWrite: (request) => /^(Create|Update|Delete)/.test(actionOf(request)),
      routes: {
        ...cache.service.routes,
        "memory-db.eu-west-1.amazonaws.com": answers({
          "POST /": ({ request, body }) => actions[actionOf(request)]!(body),
        }),
      },
    };
  },
  cloudflare() {
    const master = random();
    const policies = [
      { effect: "allow", resources: { "com.cloudflare.api.account.zone.*": "*" }, permission_groups: [{ id: "dns" }] },
    ];
    const tokens = new Keys<{ policies: object }>();
    const { id: like } = tokens.add("shop, by hand", random(), { policies });
    const at = "/client/v4/accounts/acme";
    const good = (result: unknown, more: object = {}) => ({ success: true, errors: [], result, ...more });
    const ours = () => tokens.all.filter((one) => one.id !== like);
    return {
      connection: ["cloudflare", { account: "acme", token: master }],
      rotation: { kind: "cloudflare-api-token", settings: { like } },
      routes: {
        "api.cloudflare.com": answers(
          {
            [`GET ${at}/tokens/verify`]: () => good({ status: "active" }),
            [`GET ${at}`]: () => good({ name: "Acme" }),
            [`GET ${at}/tokens`]: () =>
              good(
                tokens.all.map(({ id, name }) => ({ id, name })),
                { result_info: { page: 1, total_pages: 1 } },
              ),
            [`GET ${at}/tokens/permission_groups`]: () =>
              good(
                ["Read", "Write"].flatMap((right) => [
                  { id: `r2-${right}`, name: `Workers R2 Storage ${right}` },
                  { id: `r2-item-${right}`, name: `Workers R2 Storage Bucket Item ${right}` },
                ]),
              ),
            [`GET ${at}/tokens/{id}`]: ({ params }) => {
              const one = tokens.get(params.id);
              return one ? good({ id: one.id, name: one.name, policies: one.policies }) : 404;
            },
            [`POST ${at}/tokens`]: ({ body }) => {
              const { id, name, secret } = tokens.add(body.name, random(), { policies: body.policies });
              return good({ id, name, value: secret, policies: body.policies });
            },
            [`DELETE ${at}/tokens/{id}`]: ({ params }) =>
              tokens.delete(params.id) === 404 ? 404 : good({ id: params.id }),
          },
          { allowed: (request) => bearerOf(request) === master || tokens.has(bearerOf(request)) },
        ),
      },
      works: ({ token, accessKeyId, secretAccessKey }) =>
        accessKeyId
          ? createHash("sha256")
              .update(tokens.get(accessKeyId)?.secret ?? "")
              .digest("hex") === secretAccessKey
          : ours().some((one) => one.secret === token && JSON.stringify(one.policies) === JSON.stringify(policies)),
      count: () => ours().length,
    };
  },
  "cloudflare-r2"(): KeyService {
    const base = credentialServices.cloudflare();
    return {
      ...base,
      rotation: { kind: "cloudflare-r2-access-key", settings: { buckets: ["images"], rights: "write" } },
    };
  },
  convex() {
    const master = random();
    const keys = new Keys();
    const at = "/v1/deployments/happy-animal-1";
    return {
      connection: ["convex-team", { token: master }],
      rotation: { kind: "convex-access-key", settings: { deployment: "happy-animal-1" } },
      routes: {
        "api.convex.dev": answers(
          {
            "GET /v1/token_details": () => ({ teamId: 7 }),
            [`GET ${at}/list_deploy_keys`]: () => ({ items: keys.all.map(({ id, name }) => ({ id, name })) }),
            [`POST ${at}/create_deploy_key`]: ({ body }) => ({
              deployKey: keys.add(body.name, random("prod:happy|")).secret,
            }),
            [`POST ${at}/delete_deploy_key`]: ({ body }) => keys.delete(body.id),
          },
          { allowed: (request) => bearerOf(request) === master },
        ),
      },
      works: ({ key }) => keys.has(key),
      count: () => keys.all.length,
    };
  },
  databricks() {
    const [sessions, secrets] = [new Sessions(), new Keys()];
    const own = random();
    const at = "/api/2.0/accounts/servicePrincipals/42/credentials/secrets";
    secrets.add("", random());
    const works = ({ clientId, clientSecret }: Fields) => clientId === "robot-app" && secrets.has(clientSecret);
    const signIn = answers({
      "POST /oidc/v1/token": ({ request, text }) => {
        const form = new URLSearchParams(text);
        const basic = basicOf(request);
        const id = form.get("client_id") ?? basic.user;
        const secret = form.get("client_secret") ?? basic.password;
        const good = id === "boss" ? secret === own : works({ clientId: id, clientSecret: secret });
        return good ? sessions.open() : json({ error: "invalid_client" }, 401);
      },
    });
    const api = answers(
      {
        "GET /api/2.0/preview/scim/v2/Me": () => ({ displayName: "Boss" }),
        "GET /api/2.0/preview/scim/v2/ServicePrincipals": () => ({ Resources: [{ id: 42, displayName: "Robot" }] }),
        "GET /api/2.0/preview/scim/v2/ServicePrincipals/42": () => ({ id: 42, applicationId: "robot-app" }),
        [`GET ${at}`]: () => ({ secrets: secrets.all.map(({ id }) => ({ id })) }),
        [`POST ${at}`]: () => {
          const { id, secret } = secrets.add("", random("dose"));
          return { id, secret };
        },
        [`DELETE ${at}/{id}`]: ({ params }) => secrets.delete(params.id),
      },
      { allowed: (request) => sessions.has(bearerOf(request)) },
    );
    return {
      connection: ["databricks", { url: "https://shop.cloud.databricks.com", clientId: "boss", clientSecret: own }],
      rotation: { kind: "databricks-service-principal-secret", settings: { principal: "42" } },
      isWrite: notSignIn,
      routes: {
        "shop.cloud.databricks.com": (request) => (request.url.includes("/oidc/") ? signIn(request) : api(request)),
      },
      works,
      count: () => secrets.all.length - 1,
    };
  },
  datadog() {
    const [apiKey, applicationKey] = [random(), random()];
    const keys = new Keys();
    const show = ({ id, name }: Key<object>) => ({ id, type: "api_keys", attributes: { name } });
    return {
      connection: ["datadog", { site: "datadoghq.eu", apiKey, applicationKey }],
      rotation: { kind: "datadog-api-key", settings: {} },
      routes: {
        "api.datadoghq.eu": answers(
          {
            "GET /api/v1/validate": () => ({ valid: true }),
            "GET /api/v2/api_keys": ({ query }) => ({
              data: keys.all.filter(({ name }) => name.includes(query.get("filter") ?? "")).map(show),
            }),
            "POST /api/v2/api_keys": ({ body: { data } }) => {
              const key = keys.add(data.attributes.name, random());
              return { data: { ...show(key), attributes: { name: key.name, key: key.secret } } };
            },
            "DELETE /api/v2/api_keys/{id}": ({ params }) => (keys.delete(params.id) === 404 ? 404 : null),
          },
          {
            allowed: ({ url, headers }) =>
              url.endsWith("/validate")
                ? keys.has(headers.get("dd-api-key") ?? "")
                : headers.get("dd-api-key") === apiKey && headers.get("dd-application-key") === applicationKey,
          },
        ),
      },
      works: ({ apiKey }) => keys.has(apiKey),
      count: () => keys.all.length,
    };
  },
  "datadog-application"() {
    const [apiKey, applicationKey] = [random(), random()];
    const keys = new Keys<{ scopes: string[] }>();
    const at = "/api/v2/service_accounts/robot/application_keys";
    return {
      connection: ["datadog", { site: "datadoghq.eu", apiKey, applicationKey }],
      rotation: { kind: "datadog-application-key-secret", settings: { account: "robot", scopes: ["metrics_read"] } },
      routes: {
        "api.datadoghq.eu": answers(
          {
            "GET /api/v2/api_keys": () => ({ data: [] }),
            [`GET ${at}`]: () => ({ data: keys.all.map(({ id, name }) => ({ id, attributes: { name } })) }),
            [`POST ${at}`]: ({ body: { data } }) => {
              const { id, name, secret } = keys.add(data.attributes.name, random(), { scopes: data.attributes.scopes });
              return { data: { id, attributes: { name, key: secret } } };
            },
            [`DELETE ${at}/{id}`]: ({ params }) => (keys.delete(params.id) === 404 ? 404 : null),
          },
          {
            allowed: ({ headers }) =>
              headers.get("dd-api-key") === apiKey && headers.get("dd-application-key") === applicationKey,
          },
        ),
      },
      works: ({ applicationKey }) =>
        keys.all.some((one) => one.secret === applicationKey && one.scopes.join() === "metrics_read"),
      count: () => keys.all.length,
    };
  },
  dbt() {
    const master = random("dbtu_");
    const tokens = new Keys<{ state: number; rights: object[] }>();
    const at = "/api/v3/accounts/12";
    const live = () => tokens.all.filter(({ state }) => state === 1);
    return {
      connection: ["dbt", { url: "https://emea.dbt.com", account: "12", token: master }],
      rotation: { kind: "dbt-service-token", settings: { permissions: ["job_admin@7", "metadata_only"] } },
      routes: {
        "emea.dbt.com": answers(
          {
            [`GET ${at}/`]: () => ({ data: { name: "Acme" } }),
            [`GET ${at}/service-tokens/`]: () => ({
              data: tokens.all.map(({ id, name, state }) => ({ id, name, state })),
            }),
            [`POST ${at}/service-tokens/`]: ({ body }) => {
              const { id, name, secret } = tokens.add(body.name, random("dbtc_"), { state: 1, rights: [] });
              return { data: { id, name, state: 1, token_string: secret } };
            },
            [`POST ${at}/service-tokens/{id}/permissions/`]: ({ params, body }) => {
              const one = tokens.get(params.id);
              if (!one) return 404;
              one.rights = body;
              return { data: body };
            },
            [`DELETE ${at}/service-tokens/{id}/`]: ({ params }) => {
              const one = tokens.get(params.id);
              // It stays in the list, and does nothing any more.
              if (!one || one.state === 2) return 404;
              one.state = 2;
              return { data: { id: one.id } };
            },
          },
          { allowed: (request) => bearerOf(request) === master },
        ),
      },
      works: ({ token }) =>
        live().some(
          (one) =>
            one.secret === token && one.rights.length === 2 && JSON.stringify(one.rights).includes('"project_id":7'),
        ),
      count: () => live().length,
    };
  },
  "gitlab-group"(): KeyService {
    return gitlab(
      "gitlab-group-access-token",
      { group: "12", scopes: ["read_api"], role: "reporter" },
      "/groups/12/access_tokens",
    );
  },
  "gitlab-account"(): KeyService {
    return gitlab(
      "gitlab-service-account-token",
      { group: "12", account: "34", scopes: ["read_api"] },
      "/groups/12/service_accounts/34/personal_access_tokens",
    );
  },
  "hp-ilo"() {
    const accounts = new Map([
      ["Administrator", "boss-password"],
      ["app-a", "typed-by-hand"],
      ["app-b", "typed-by-hand"],
    ]);
    const names = () => [...accounts.keys()];
    const at = "/redfish/v1/AccountService/Accounts";
    return {
      connection: ["hp-ilo", { url: "https://ilo.example.com", user: "Administrator", password: "boss-password" }],
      rotation: { kind: "hp-ilo-local-account", settings: { accounts: ["app-a", "app-b"] } },
      routes: {
        "ilo.example.com": answers(
          {
            "GET /redfish/v1/Systems/": () => ({ Members: [] }),
            [`GET ${at}/`]: () => ({ Members: names().map((_, i) => ({ "@odata.id": `${at}/${i + 1}/` })) }),
            [`GET ${at}/{n}/`]: ({ params }) => ({
              "@odata.id": `${at}/${params.n}/`,
              UserName: names()[Number(params.n) - 1],
            }),
            [`PATCH ${at}/{n}/`]: ({ params, body }) => {
              if (body.Password.length > 39) return 400;
              accounts.set(names()[Number(params.n) - 1]!, body.Password);
              return {};
            },
          },
          { allowed: (request) => accounts.get(basicOf(request).user) === basicOf(request).password },
        ),
      },
      works: ({ username = "", password }) => accounts.get(username) === password,
      count: () => 0,
    };
  },
  windows() {
    const accounts = new Map([
      ["Administrator", "boss-password"],
      ["app-a", "typed-by-hand"],
      ["app-b", "typed-by-hand"],
    ]);
    const shells = new Map<string, { script: string; input: string[] }>();
    const run = (script: string, [name = "", password = ""]: string[]) => {
      if (script.includes("Set-LocalUser")) {
        if (!accounts.has(name)) return ["", `User ${name} was not found, and the password ${password} was not set.`];
        accounts.set(name, password);
        return ["", ""];
      }
      if (script.includes("ValidateCredentials"))
        return [accounts.get(name) === password ? "True\r\n" : "False\r\n", ""];
      if (script.includes("Get-LocalUser")) return ["app-a\r\napp-b\r\n", ""];
      return ["BOX\\Administrator\r\n", ""];
    };
    const soap = (body: string) => new Response(`<s:Envelope><s:Body>${body}</s:Body></s:Envelope>`);
    const route: Route = async (request) => {
      if (basicOf(request).password !== accounts.get("Administrator")) return new Response("", { status: 401 });
      const xml = await request.text();
      const action = /Action[^>]*>([^<]+)</.exec(xml)![1]!.split("/").at(-1);
      const id = /Name="ShellId">([^<]+)</.exec(xml)?.[1] ?? "";
      if (action === "Create") {
        const made = random();
        shells.set(made, { script: "", input: [] });
        return soap(`<w:Selector Name="ShellId">${made}</w:Selector>`);
      }
      const shell = shells.get(id)!;
      if (action === "Command") {
        shell.script = Buffer.from(/-EncodedCommand (\S+?)</.exec(xml)![1]!, "base64").toString("utf16le");
        return soap("<rsp:CommandId>one</rsp:CommandId>");
      }
      if (action === "Send") {
        shell.input = Buffer.from(/<r:Stream[^>]*>([^<]*)</.exec(xml)![1]!, "base64")
          .toString()
          .split("\r\n");
        return soap("");
      }
      if (action === "Receive") {
        const [out, bad] = run(shell.script, shell.input) as [string, string];
        return soap(
          `<rsp:Stream Name="stdout" CommandId="one">${btoa(out)}</rsp:Stream><rsp:Stream Name="stderr" CommandId="one">${btoa(bad)}</rsp:Stream><rsp:CommandState State="http://x/CommandState/Done"><rsp:ExitCode>${bad ? 1 : 0}</rsp:ExitCode></rsp:CommandState>`,
        );
      }
      shells.delete(id);
      return soap("");
    };
    return {
      connection: ["winrm", { url: "https://box.example.com:5986", user: "Administrator", password: "boss-password" }],
      rotation: { kind: "windows-local-account", settings: { accounts: ["app-a", "app-b"] } },
      routes: { "box.example.com:5986": route },
      works: ({ username = "", password }) => accounts.get(username) === password,
      // A shell that stays open is something left behind too.
      count: () => shells.size,
    };
  },
  "ibm-api-connect"() {
    const sessions = new Sessions();
    const keys = new Keys<{ clientId: string }>();
    const at = "/api/apps/acme/sandbox/web/shop/credentials";
    const signIn = answers({
      "POST /api/token": ({ body }) =>
        body.password === "boss-password" && body.realm === "provider/default-idp-2"
          ? sessions.open()
          : json({ error: "bad" }, 401),
    });
    const api = answers(
      {
        [`POST ${at}`]: ({ body }) => {
          const { name, secret, clientId } = keys.add(body.name, random(), { clientId: random() });
          return { name, client_id: clientId, client_secret: secret };
        },
        [`DELETE ${at}/{name}`]: ({ params }) => keys.delete(keys.all.find(({ name }) => name === params.name)?.id),
      },
      { allowed: (request) => sessions.has(bearerOf(request)) },
    );
    return {
      connection: [
        "ibm-api-connect",
        {
          url: "https://apic.example.com/api",
          realm: "provider/default-idp-2",
          user: "boss",
          password: "boss-password",
          clientId: "toolkit",
          clientSecret: "toolkit-secret",
        },
      ],
      dynamic: {
        kind: "ibm-api-connect",
        settings: { organization: "acme", catalog: "sandbox", consumer: "web", app: "shop" },
      },
      isWrite: notSignIn,
      routes: { "apic.example.com": (request) => (request.url.endsWith("/token") ? signIn(request) : api(request)) },
      works: ({ clientId, clientSecret }) =>
        keys.all.some((one) => one.clientId === clientId && one.secret === clientSecret),
      count: () => keys.all.length,
    };
  },
  "mongodb-atlas"() {
    const sessions = new Sessions();
    const users = new Map<string, { password: string; roles: object[]; until: number }>();
    const at = "/api/atlas/v2/groups/project-1/databaseUsers";
    const signIn = answers({
      "POST /api/oauth/token": ({ request }) =>
        basicOf(request).password === "atlas-secret" ? sessions.open() : json({ error: "invalid_client" }, 401),
    });
    const api = answers(
      {
        "GET /api/atlas/v2/groups": () => ({ results: [{ id: "project-1", name: "Shop" }] }),
        [`POST ${at}`]: ({ body }) => {
          users.set(body.username, {
            password: body.password,
            roles: body.roles,
            until: Date.parse(body.deleteAfterDate),
          });
          return { username: body.username };
        },
        [`PATCH ${at}/admin/{name}`]: ({ params, body }) => {
          const one = users.get(params.name!);
          if (!one) return 404;
          one.until = Date.parse(body.deleteAfterDate);
          return {};
        },
        [`DELETE ${at}/admin/{name}`]: ({ params }) => (users.delete(params.name!) ? null : 404),
      },
      {
        allowed: (request) =>
          sessions.has(bearerOf(request)) && !!request.headers.get("accept")?.includes("vnd.atlas.2025"),
      },
    );
    return {
      connection: ["mongodb-atlas", { clientId: "mdb_sa_id_1", clientSecret: "atlas-secret" }],
      dynamic: { kind: "mongo-atlas", settings: { project: "project-1", database: "shop", rights: "read" } },
      isWrite: notSignIn,
      routes: {
        "cloud.mongodb.com": (request) => (request.url.endsWith("/oauth/token") ? signIn(request) : api(request)),
      },
      works({ username = "", password }) {
        const one = users.get(username);
        return (
          !!one &&
          one.password === password &&
          one.until > Date.now() &&
          JSON.stringify(one.roles) === '[{"roleName":"read","databaseName":"shop"}]'
        );
      },
      count: () => users.size,
    };
  },
  oauth2() {
    const live = new Set<string>();
    return {
      connection: [
        "oauth2",
        {
          tokenUrl: "https://login.example.com/token",
          revocationUrl: "https://login.example.com/revoke",
          clientId: "shop:1",
          clientSecret: "a+b c",
        },
      ],
      dynamic: { kind: "oauth2", settings: { scopes: ["orders:read"] } },
      isWrite: (_, body) => body.includes("scope="),
      routes: {
        "login.example.com": answers(
          {
            "POST /token": ({ text }) => {
              const form = new URLSearchParams(text);
              const access_token = random("at_");
              if (form.get("scope") === "orders:read") live.add(access_token);
              return { access_token, token_type: "Bearer", expires_in: 1800 };
            },
            "POST /revoke": ({ text }) => {
              live.delete(new URLSearchParams(text).get("token")!);
              return {};
            },
          },
          {
            allowed: (request) => {
              const [id = "", secret = ""] = atob(bearerOf(request)).split(":");
              const read = (text: string) => new URLSearchParams(`x=${text}`).get("x");
              return read(id) === "shop:1" && read(secret) === "a+b c";
            },
          },
        ),
      },
      works: ({ accessToken = "" }) => live.has(accessToken),
      count: () => live.size,
    };
  },
  github() {
    const app = pair();
    const live = new Map<string, object>();
    const asApp = (request: Request) => {
      const [head, claims, signature = ""] = bearerOf(request).split(".");
      return (
        !!claims &&
        verify("sha256", Buffer.from(`${head}.${claims}`), app.publicKey, Buffer.from(signature, "base64url"))
      );
    };
    return {
      connection: ["github-app", { appId: "7", installationId: "9", privateKey: app.privateKey }],
      dynamic: { kind: "github", settings: { repositories: ["shop"], permissions: { contents: "read" } } },
      // The first token is for ourselves.
      isWrite: (request, body) => request.method === "POST" && body.includes("shop"),
      routes: {
        "api.github.com": answers(
          {
            "GET /app": () => ({ slug: "hirz" }),
            "POST /app/installations/9/access_tokens": ({ body }) => {
              const token = random("ghs_");
              live.set(token, body);
              return { token, expires_at: new Date(Date.now() + 3_600_000).toISOString() };
            },
            "DELETE /installation/token": ({ request }) => (live.delete(bearerOf(request)) ? null : 401),
          },
          { allowed: (request) => asApp(request) || live.has(bearerOf(request)) },
        ),
      },
      works: ({ token = "" }) =>
        JSON.stringify(live.get(token)) === '{"permissions":{"contents":"read"},"repositories":["shop"]}',
      count: () => [...live.values()].filter((body) => JSON.stringify(body)?.includes("shop")).length,
    };
  },
  okta() {
    const secrets = new Keys<{ status: string }>();
    const first = secrets.add("", random(), { status: "ACTIVE" });
    const at = "/api/v1/apps/app-1/credentials/secrets";
    const works = ({ clientId, clientSecret }: Fields) =>
      clientId === "client-1" && secrets.all.some((one) => one.secret === clientSecret && one.status === "ACTIVE");
    const signIn = answers({
      "POST /oauth2/v1/introspect": ({ request }) => {
        const { user, password } = basicOf(request);
        return works({ clientId: user, clientSecret: password })
          ? { active: false }
          : json({ error: "invalid_client" }, 401);
      },
    });
    const api = answers(
      {
        "GET /api/v1/users/me": () => ({ profile: { login: "boss@example.com" } }),
        "GET /api/v1/apps/app-1": () => ({ credentials: { oauthClient: { client_id: "client-1" } } }),
        [`GET ${at}`]: () => secrets.all.map(({ id, status }) => ({ id, status })),
        [`POST ${at}`]: () => {
          if (secrets.all.length === 2) return json({ errorCode: "E0000001" }, 400);
          const { id, secret } = secrets.add("", random(), { status: "ACTIVE" });
          return { id, client_secret: secret, status: "ACTIVE" };
        },
        [`POST ${at}/{id}/lifecycle/deactivate`]: ({ params }) => {
          const one = secrets.get(params.id);
          if (!one) return 404;
          one.status = "INACTIVE";
          return {};
        },
        [`DELETE ${at}/{id}`]: ({ params }) =>
          secrets.get(params.id)?.status === "ACTIVE" ? 400 : secrets.delete(params.id),
      },
      { allowed: (request) => request.headers.get("authorization") === "SSWS okta-token" },
    );
    return {
      connection: ["okta", { domain: "acme.okta.com", token: "okta-token" }],
      rotation: { kind: "okta-client-secret", settings: { app: "app-1" } },
      isWrite: notSignIn,
      routes: { "acme.okta.com": (request) => (request.url.includes("introspect") ? signIn(request) : api(request)) },
      works,
      makeRoom: () => void secrets.delete(first.id),
      count: () => secrets.all.filter((one) => one !== first).length,
    };
  },
  openai() {
    const master = random("sk-admin-");
    const accounts = new Keys();
    const at = "/v1/organization/projects/proj_1/service_accounts";
    return {
      connection: ["openai-admin", { key: master }],
      rotation: { kind: "openai-service-account", settings: { project: "proj_1" } },
      routes: {
        "api.openai.com": answers(
          {
            "GET /v1/organization/projects": () => ({ data: [{ id: "proj_1", name: "Shop" }], has_more: false }),
            "GET /v1/models": () => ({ data: [] }),
            [`GET ${at}`]: () => ({ data: accounts.all.map(({ id, name }) => ({ id, name })), has_more: false }),
            [`POST ${at}`]: ({ body }) => {
              const { id, name, secret } = accounts.add(body.name, random("sk-svcacct-"));
              return { id, name, api_key: { id: random("key_"), value: secret } };
            },
            [`DELETE ${at}/{id}`]: ({ params }) => accounts.delete(params.id),
          },
          {
            allowed: (request) =>
              request.url.endsWith("/models") ? accounts.has(bearerOf(request)) : bearerOf(request) === master,
          },
        ),
      },
      works: ({ apiKey }) => accounts.has(apiKey),
      count: () => accounts.all.length,
    };
  },
  openrouter() {
    const master = random("sk-or-v1-");
    const keys = new Keys<{ limit?: number; until: number }>();
    return {
      connection: ["openrouter", { key: master }],
      rotation: { kind: "openrouter-api-key", settings: { limit: 5 } },
      dynamic: { kind: "openrouter", settings: { limit: 5 } },
      routes: {
        "openrouter.ai": answers(
          {
            "GET /api/v1/key": () => ({ data: { label: "x" } }),
            "GET /api/v1/keys": ({ query }) => ({
              data: keys.all.slice(Number(query.get("offset") ?? 0)).map(({ id, name }) => ({ hash: id, name })),
            }),
            "POST /api/v1/keys": ({ body }) => {
              const until = body.expires_at ? Date.parse(body.expires_at) : Number.POSITIVE_INFINITY;
              const { id, name, secret } = keys.add(body.name, random("sk-or-v1-"), { limit: body.limit, until });
              return { key: secret, data: { hash: id, name } };
            },
            "DELETE /api/v1/keys/{id}": ({ params }) => keys.delete(params.id),
          },
          {
            allowed: (request) =>
              request.url.endsWith("/key") ? keys.has(bearerOf(request)) : bearerOf(request) === master,
          },
        ),
      },
      works: ({ apiKey }) => keys.all.some((one) => one.secret === apiKey && one.limit === 5 && one.until > Date.now()),
      count: () => keys.all.length,
    };
  },
  planetscale() {
    const passwords = new Keys<{ role: string; until: number }>();
    const at = "/v1/organizations/acme/databases/shop/branches/main/passwords";
    return {
      connection: ["planetscale", { organization: "acme", tokenId: "id-1", token: "pscale_tkn_1" }],
      dynamic: { kind: "planetscale", settings: { database: "shop", branch: "main", role: "reader" } },
      routes: {
        "api.planetscale.com": answers(
          {
            "GET /v1/organizations/acme": () => ({ name: "acme" }),
            [`GET ${at}`]: () => ({ data: passwords.all.map(({ id, name }) => ({ id, name })), next_page: null }),
            [`POST ${at}`]: ({ body }) => {
              const until = Date.now() + body.ttl * 1000;
              const { id, name, secret } = passwords.add(body.name, random("pscale_pw_"), { role: body.role, until });
              return {
                id,
                name,
                username: `u${id}`,
                plain_text: secret,
                access_host_url: "eu.connect.psdb.cloud",
                expires_at: new Date(until).toISOString(),
              };
            },
            [`DELETE ${at}/{id}`]: ({ params }) => (passwords.delete(params.id) === 404 ? 404 : null),
          },
          { allowed: (request) => request.headers.get("authorization") === "id-1:pscale_tkn_1" },
        ),
      },
      works: ({ password }) =>
        passwords.all.some((one) => one.secret === password && one.role === "reader" && one.until > Date.now()),
      count: () => passwords.all.length,
    };
  },
  salesforce() {
    const sessions = new Sessions();
    const own = random();
    type Consumer = { id: string; key: string; secret: string };
    const make = (): Consumer => ({ id: random("888"), key: random("3MVG"), secret: random() });
    let main = make();
    let staged: Consumer | undefined;
    const first = main;
    const at = "/services/data/v65.0/apps/oauth/credentials/app-1";
    const works = ({ consumerKey, consumerSecret }: Fields) =>
      [main, staged].some((one) => one?.key === consumerKey && one?.secret === consumerSecret);
    const signIn = answers({
      "POST /services/oauth2/token": ({ text }) =>
        new URLSearchParams(text).get("client_secret") === own
          ? sessions.open()
          : json({ error: "invalid_client" }, 401),
    });
    const api = answers(
      {
        "GET /services/data/v65.0/apps/oauth/usage": () => ({ apps: [{ identifier: "app-1", name: "Shop" }] }),
        [`GET ${at}`]: () => ({ consumers: [main] }),
        [`GET ${at}/{id}/staged`]: () => staged ?? 404,
        [`POST ${at}/{id}/staged`]: () => {
          if (staged) return 400;
          staged = make();
          return staged;
        },
        [`PATCH ${at}/{id}/staged/{one}`]: ({ body, params }) => {
          if (body.command !== "rotate" || params.one !== staged?.id) return 400;
          [main, staged] = [staged!, main];
          return {};
        },
        [`DELETE ${at}/{id}/staged/{one}`]: ({ params }) => {
          if (params.one !== staged?.id) return 404;
          staged = undefined;
          return null;
        },
      },
      { allowed: (request) => sessions.has(bearerOf(request)) },
    );
    return {
      connection: ["salesforce", { url: "https://acme.my.salesforce.com", clientId: "boss", clientSecret: own }],
      rotation: { kind: "salesforce-oauth-credentials", settings: { app: "app-1" } },
      isWrite: notSignIn,
      routes: {
        "acme.my.salesforce.com": (request) => (request.url.includes("/oauth2/") ? signIn(request) : api(request)),
      },
      works,
      makeRoom() {
        if (staged === first) staged = undefined;
      },
      count: () => [main, staged].filter((one) => one && one !== first).length,
    };
  },
  snowflake() {
    const token = random();
    type User = { name: string; RSA_PUBLIC_KEY: string | null; RSA_PUBLIC_KEY_2: string | null; role?: string };
    const users = new Map<string, User>([
      ["SHOP", { name: "SHOP", RSA_PUBLIC_KEY: "by hand", RSA_PUBLIC_KEY_2: null }],
    ]);
    const print = (key: string | null) =>
      key ? `SHA256:${createHash("sha256").update(Buffer.from(key, "base64")).digest("base64")}` : "null";
    const rows = (columns: string[], data: (string | null)[][]) => ({
      resultSetMetaData: { rowType: columns.map((name) => ({ name })) },
      data,
    });
    /** Statements that it knows, and what each does. */
    const does: [RegExp, (...found: string[]) => object | undefined][] = [
      [
        /^CREATE USER (\w+) TYPE = SERVICE RSA_PUBLIC_KEY = '([^']+)' DEFAULT_ROLE = "READER"/,
        (name = "", key = "") => users.set(name, { name, RSA_PUBLIC_KEY: key, RSA_PUBLIC_KEY_2: null }) && undefined,
      ],
      [/^GRANT ROLE "(\w+)" TO USER (\w+)$/, (role, to = "") => Object.assign(users.get(to)!, { role }) && undefined],
      [/^DROP USER IF EXISTS (\w+)$/, (name = "") => void users.delete(name)],
      [
        /^DESC USER "(\w+)"$/,
        (name = "") => {
          const user = users.get(name)!;
          return rows(
            ["property", "value"],
            [
              ["NAME", name],
              ["RSA_PUBLIC_KEY_FP", print(user.RSA_PUBLIC_KEY)],
              ["RSA_PUBLIC_KEY_2_FP", print(user.RSA_PUBLIC_KEY_2)],
            ],
          );
        },
      ],
      [
        /^ALTER USER "(\w+)" SET (\w+) = '([^']+)'$/,
        (name = "", slot = "", key) => void Object.assign(users.get(name)!, { [slot]: key }),
      ],
      [
        /^ALTER USER "(\w+)" UNSET (\w+)$/,
        (name = "", slot = "") => void Object.assign(users.get(name)!, { [slot]: null }),
      ],
      [/^SELECT CURRENT_USER/, () => rows(["ME"], [["BOSS"]])],
      [/^select 1$/, () => rows(["1"], [["1"]])],
      [/^select (name) from orders$/, () => rows(["NAME"], [["a table"], ["a chair"], [null]])],
      [/^SHOW (USERS|ROLES|WAREHOUSES)$/, (what) => rows(["name"], [[what === "USERS" ? "SHOP" : "READER"]])],
    ];
    const run = (text: string) => {
      for (const [pattern, work] of does) {
        const found = pattern.exec(text);
        if (found) return work(...found.slice(1)) ?? rows(["status"], [["done"]]);
      }
      return json({ message: `Unknown statement: ${text}` }, 422);
    };
    /** Somebody with a key pair says who they are, with which key, and signs it. */
    const signed = (proof: string) => {
      const [head = "", claims = "", signature = ""] = proof.split(".");
      if (!signature) return false;
      const { iss, sub, exp } = JSON.parse(Buffer.from(claims, "base64url").toString());
      const user = users.get(sub.split(".")[1]);
      const known = [user?.RSA_PUBLIC_KEY, user?.RSA_PUBLIC_KEY_2].find(
        (key) => iss === `${sub}.${print(key ?? null)}`,
      );
      if (!known || sub !== `ACME-MAIN_EU.${user?.name}` || exp * 1000 < Date.now()) return false;
      const key = createPublicKey({ key: Buffer.from(known, "base64"), format: "der", type: "spki" });
      return verify("sha256", Buffer.from(`${head}.${claims}`), key, Buffer.from(signature, "base64url"));
    };
    const mine = () =>
      [...users.values()]
        .flatMap((user) => [user.RSA_PUBLIC_KEY, user.RSA_PUBLIC_KEY_2])
        .filter((key) => key && key !== "by hand");
    return {
      connection: ["snowflake", { account: "acme-main_eu", token }],
      rotation: { kind: "snowflake-user-key-pair", settings: { user: "SHOP" } },
      dynamic: { kind: "snowflake", settings: { role: "READER" } },
      isWrite: (_, body) => /ALTER|CREATE/.test(body),
      routes: {
        "acme-main-eu.snowflakecomputing.com": answers(
          { "POST /api/v2/statements": ({ body }) => run(body.statement) },
          { allowed: (request) => bearerOf(request) === token || signed(bearerOf(request)) },
        ),
      },
      works({ username, user, privateKey }) {
        const one = users.get(username ?? user ?? "");
        if (!one || !privateKey || (username && one.role !== "READER")) return false;
        const key = createPublicKey(privateKey).export({ type: "spki", format: "der" }).toString("base64");
        return [one.RSA_PUBLIC_KEY, one.RSA_PUBLIC_KEY_2].includes(key);
      },
      makeRoom() {
        const shop = users.get("SHOP")!;
        if (shop.RSA_PUBLIC_KEY === "by hand") shop.RSA_PUBLIC_KEY = null;
      },
      count: () => mine().length,
    };
  },
  stripe() {
    const master = random("sk_live_");
    const keys = new Keys<{ status: string; rights: string }>();
    const live = () => keys.all.filter(({ status }) => status === "active");
    return {
      connection: ["stripe", { key: master }],
      rotation: { kind: "stripe-api-key", settings: { permissions: ["charge_read"] } },
      routes: {
        "api.stripe.com": answers(
          {
            "GET /v2/iam/api_keys": () => ({
              data: keys.all.map(({ id, name, status }) => ({ id, name, status })),
              next_page_url: null,
            }),
            "POST /v2/iam/api_keys": async ({ body }) => {
              const { id, name, secret } = keys.add(body.name, random("rk_live_"), {
                status: "active",
                rights: body.permissions.join(),
              });
              const { data, algorithm } = body.public_key.pem_key;
              if (algorithm !== "RSA") return 400;
              const ciphertext = await new CompactEncrypt(new TextEncoder().encode(secret))
                .setProtectedHeader({ alg: "RSA-OAEP-256", enc: "A256GCM" })
                .encrypt(await importSPKI(data, "RSA-OAEP-256"));
              return { id, name, status: "active", secret_key: { encrypted_secret: { ciphertext, format: "jwe" } } };
            },
            "POST /v2/iam/api_keys/{id}/expire": ({ params }) => {
              const one = keys.get(params.id);
              if (!one) return 404;
              one.status = "expired";
              return { id: one.id, status: "expired" };
            },
          },
          { allowed: (request) => bearerOf(request) === master && !!request.headers.get("stripe-version") },
        ),
      },
      works: ({ apiKey }) => live().some((one) => one.secret === apiKey && one.rights === "charge_read"),
      count: () => live().length,
    };
  },
  supabase() {
    const master = random("sbp_");
    const keys = new Keys<{ type: string }>();
    const at = "/v1/projects/shop/api-keys";
    return {
      connection: ["supabase", { token: master }],
      rotation: { kind: "supabase-api-key", settings: { project: "shop" } },
      routes: {
        "api.supabase.com": answers(
          {
            "GET /v1/projects": () => [{ id: "shop", name: "Shop" }],
            "GET /v1/organizations": () => [{ id: "acme", name: "Acme" }],
            [`GET ${at}`]: () => keys.all.map(({ id, name, type }) => ({ id, name, type })),
            [`POST ${at}`]: ({ body, query }) => {
              const { id, name, secret } = keys.add(body.name, random("sb_secret_"), { type: body.type });
              return { id, name, api_key: query.get("reveal") === "true" ? secret : "sb_secret_•••" };
            },
            [`DELETE ${at}/{id}`]: ({ params }) => keys.delete(params.id),
          },
          { allowed: (request) => bearerOf(request) === master },
        ),
      },
      works: ({ apiKey }) => keys.all.some((one) => one.secret === apiKey && one.type === "secret"),
      count: () => keys.all.length,
    };
  },
  tailscale() {
    const sessions = new Sessions();
    const keys = new Keys<{ tags: string; until: number }>();
    const signIn = answers({
      "POST /api/v2/oauth/token": ({ text }) =>
        new URLSearchParams(text).get("client_secret") === "tskey-client-1"
          ? sessions.open()
          : json({ message: "no" }, 401),
    });
    const api = answers(
      {
        "GET /api/v2/tailnet/-/keys": () => ({ keys: keys.all.map(({ id }) => ({ id })) }),
        "GET /api/v2/tailnet/-/keys/{id}": ({ params }) => {
          const one = keys.get(params.id);
          return one ? { id: one.id, description: one.name } : 404;
        },
        "POST /api/v2/tailnet/-/keys": ({ body }) => {
          const until = Date.now() + body.expirySeconds * 1000;
          const { id, secret } = keys.add(body.description, random("tskey-auth-"), {
            tags: body.capabilities.devices.create.tags.join(),
            until,
          });
          return { id, key: secret, expires: new Date(until).toISOString() };
        },
        "DELETE /api/v2/tailnet/-/keys/{id}": ({ params }) => keys.delete(params.id),
      },
      { allowed: (request) => sessions.has(bearerOf(request)) },
    );
    return {
      connection: ["tailscale", { clientId: "k1", clientSecret: "tskey-client-1" }],
      dynamic: { kind: "tailscale", settings: { tags: ["tag:ci"] } },
      isWrite: notSignIn,
      routes: { "api.tailscale.com": (request) => (request.url.includes("/oauth/") ? signIn(request) : api(request)) },
      works: ({ authKey }) =>
        keys.all.some((one) => one.secret === authKey && one.tags === "tag:ci" && one.until > Date.now()),
      count: () => keys.all.length,
    };
  },
} satisfies Record<string, () => KeyService>;

function gitlab(kind: RotationKind, settings: Record<string, unknown>, path: string): KeyService {
  const master = random("glpat-");
  const tokens = new Keys<{ revoked: boolean; scopes: string; level?: number }>();
  const at = `/api/v4${path}`;
  const live = (secret?: string) => tokens.all.filter((one) => !one.revoked && (!secret || one.secret === secret));
  const list = <T>(items: T[]) => Response.json(items, { headers: { "x-next-page": "" } });
  return {
    connection: ["gitlab", { url: "https://git.example.com", token: master }],
    rotation: { kind, settings },
    routes: {
      "git.example.com": answers(
        {
          "GET /api/v4/user": () => ({ username: "boss" }),
          "GET /api/v4/groups": () => list([{ id: 12, full_path: "acme" }]),
          [`GET ${at}`]: () =>
            list(tokens.all.map(({ id, name, revoked }) => ({ id, name, revoked, active: !revoked }))),
          [`POST ${at}`]: ({ body }) => {
            const days = (Date.parse(body.expires_at) - Date.now()) / 86_400_000;
            if (!(days > 0 && days <= 365)) return 400;
            const { id, name, secret } = tokens.add(body.name, random("glpat-"), {
              revoked: false,
              scopes: body.scopes.join(),
              level: body.access_level,
            });
            return { id, name, token: secret };
          },
          [`DELETE ${at}/{id}`]: ({ params }) => {
            const one = tokens.get(params.id);
            if (!one || one.revoked) return 404;
            // The list keeps it, and says that it was revoked.
            one.revoked = true;
            return null;
          },
        },
        {
          allowed: ({ headers }) => {
            const given = headers.get("private-token") ?? "";
            return given === master || live(given).length > 0;
          },
        },
      ),
    },
    works: ({ token = "-" }) =>
      live(token).some((one) => one.scopes === "read_api" && (path.includes("service") || one.level === 20)),
    count: () => live().length,
  };
}
