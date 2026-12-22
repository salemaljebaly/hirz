import { editEnv, parse } from "@hirz/formats";
import { answers, Shelf, type StandIns, withToken } from "./stand-in";

const token = "service-token";
const signedIn = withToken(token);
const json = (body: object, status = 200) => Response.json(body, { status });

/** Application platforms with a dashboard, tools for tests and agents, and other places that keep secrets. */
export const tools = {
  "laravel-forge"() {
    const first = "# The shop\nAPP_NAME=Shop\n\nSOMEBODY_ELSES=theirs # keep\n";
    let file = first;
    let late: string | undefined;
    const values = () => Object.fromEntries(parse(file, "env").map(({ name, value }) => [name, value]));
    /** The file itself is what counts, so changes by hand go into it. */
    class File extends Shelf {
      override set(key: string, value: string) {
        file = editEnv(file ?? first, new Map([[key, value]]));
        return super.set(key, value);
      }
      override delete(key: string) {
        file = editEnv(file, new Map([[key, undefined]]));
        return super.delete(key);
      }
      override get values() {
        return values();
      }
    }
    const there = new File({});
    const base = "/api/orgs/acme/servers/1/sites/2/environment";
    return {
      connection: ["laravel-forge", { organization: "acme", token }],
      target: { server: "1", site: "2" },
      there,
      routes: {
        "forge.laravel.com": answers(
          {
            "GET /api/orgs/acme": () => ({ data: { attributes: { name: "Acme" } } }),
            [`GET ${base}`]: () => {
              const content = file;
              // Written a moment after the answer.
              if (late !== undefined) file = late;
              late = undefined;
              return { data: { id: "2", type: "environments", attributes: { content } } };
            },
            [`PUT ${base}`]: ({ body }) => {
              if (!body.environment.startsWith("# The shop\n")) return 422;
              late = body.environment;
              return new Response(null, { status: 202 });
            },
          },
          signedIn,
        ),
      },
    };
  },
  checkly() {
    const there = new Shelf();
    return {
      connection: ["checkly", { account: "acc", apiKey: token }],
      target: { hidden: false },
      there,
      routes: {
        "api.checklyhq.com": answers(
          {
            "GET /v1/accounts/me": ({ request }) =>
              request.headers.get("x-checkly-account") === "acc" ? { name: "Acme" } : 403,
            "GET /v1/variables": () =>
              there.list.map(({ key, value }) => ({ key, value, secret: false, locked: false })),
            "POST /v1/variables": ({ body }) => {
              if (there.rows.has(body.key)) return 409;
              there.set(body.key, body.value);
              return json({}, 201);
            },
            "PUT /v1/variables/{key}": ({ params, body }) => {
              there.set(params.key!, body.value);
              return {};
            },
            "DELETE /v1/variables/{key}": ({ params }) => (there.delete(params.key!) ? undefined : 404),
          },
          signedIn,
        ),
      },
    };
  },
  humanitec() {
    const there = new Shelf();
    const base = "/orgs/acme/apps/shop/envs/prod/values";
    return {
      connection: ["humanitec", { organization: "acme", token }],
      target: { app: "shop", environment: "prod" },
      there,
      routes: {
        "api.humanitec.io": answers(
          {
            "GET /orgs/acme": () => ({ id: "acme", name: "Acme" }),
            [`GET ${base}`]: () => [
              { key: "API_KEY", source: "app", is_secret: true, updated_at: "2026-01-01T00:00:00Z" },
              ...there.list.map(({ key, at }) => ({ key, source: "env", is_secret: true, value: "", updated_at: at })),
            ],
            [`POST ${base}`]: ({ body }) => {
              if (there.rows.has(body.key) || !body.is_secret || !body.description) return 409;
              there.set(body.key, body.value);
              return json({}, 201);
            },
            [`PATCH ${base}/{key}`]: ({ params, body }) => {
              there.set(params.key!, body.value);
              return {};
            },
            [`DELETE ${base}/{key}`]: ({ params }) => (there.delete(params.key!) ? undefined : 404),
          },
          signedIn,
        ),
      },
    };
  },
  "hasura-cloud"() {
    const there = new Shelf({ SOMEBODY_ELSES: "theirs", HASURA_GRAPHQL_DATABASE_URL: "postgres://" });
    const hash = () => Bun.hash(JSON.stringify(there.values)).toString();
    return {
      connection: ["hasura-cloud", { token }],
      target: { project: "tenant-1" },
      there,
      isWrite: (_: Request, body: string) => body.includes("mutation"),
      routes: {
        "data.pro.hasura.io": answers(
          {
            "POST /v1/graphql": ({ body: { query, variables } }) => {
              if (query.includes("projects"))
                return { data: { projects: [{ name: "Shop", tenant: { id: "tenant-1" } }] } };
              if (variables.id !== "tenant-1") return { errors: [{ message: "tenant not found" }] };
              if (query.includes("mutation") && variables.hash !== hash()) return { errors: [{ message: "stale" }] };
              if (query.includes("updateTenantEnv")) for (const { key, value } of variables.envs) there.set(key, value);
              if (query.includes("deleteTenantEnv")) for (const key of variables.gone) there.delete(key);
              const answer = { hash: hash(), envVars: there.values };
              return { data: { getTenantEnv: answer, updateTenantEnv: answer, deleteTenantEnv: answer } };
            },
          },
          withToken(token, "authorization", "pat "),
        ),
      },
    };
  },
  portainer() {
    const there = new Shelf();
    const file = "services: { web: { image: nginx } }";
    return {
      connection: ["portainer", { url: "https://portainer.example.com", apiKey: token }],
      target: { stack: "3" },
      there,
      routes: {
        "portainer.example.com": answers(
          {
            "GET /api/users/me": () => ({ Username: "ada" }),
            "GET /api/stacks/3": () => ({
              Id: 3,
              Name: "shop",
              EndpointId: 2,
              Env: there.list.map(({ key, value }) => ({ name: key, value })),
            }),
            "GET /api/stacks/3/file": () => ({ StackFileContent: file }),
            "PUT /api/stacks/3": ({ query, body }) => {
              if (query.get("endpointId") !== "2" || body.stackFileContent !== file || body.prune) return 400;
              there.replace(
                Object.fromEntries(body.env.map((one: { name: string; value: string }) => [one.name, one.value])),
              );
              return {};
            },
          },
          withToken(token, "x-api-key", ""),
        ),
      },
    };
  },
  coolify() {
    const there = new Shelf();
    const base = "/api/v1/applications/app-1/envs";
    return {
      connection: ["coolify", { url: "https://coolify.example.com", token }],
      target: { resource: "app-1" },
      there,
      routes: {
        "coolify.example.com": answers(
          {
            "GET /api/v1/teams/current": () => ({ name: "Acme" }),
            [`GET ${base}`]: () => [
              { uuid: "p", key: "API_KEY", value: "x", is_preview: true },
              ...there.list.map(({ key, value, id }) => ({ uuid: id, key, value, is_preview: false })),
            ],
            [`POST ${base}`]: ({ body }) => {
              if (there.rows.has(body.key) || !body.is_literal || body.is_preview) return 409;
              there.set(body.key, body.value);
              return json({ uuid: "x" }, 201);
            },
            [`PATCH ${base}`]: ({ body }) => {
              if (!there.rows.has(body.key)) return 404;
              there.set(body.key, body.value);
              return json({}, 201);
            },
            [`DELETE ${base}/{id}`]: ({ params }) => {
              there.delete(there.byId(params.id!)!);
              return { message: "gone" };
            },
          },
          signedIn,
        ),
      },
    };
  },
  "cloud-66"() {
    const there = new Shelf();
    const base = "/api/3/stacks/st1/environments";
    return {
      connection: ["cloud-66", { token }],
      target: { stack: "st1" },
      there,
      routes: {
        "app.cloud66.com": answers(
          {
            "GET /api/3/stacks.json": () => ({ response: [{ uid: "st1", name: "Shop" }], pagination: { next: null } }),
            [`GET ${base}.json`]: ({ query }) => {
              const page = Number(query.get("page"));
              const all = there.list.map(({ key, value }) => ({ key, value, readonly: false }));
              return {
                response: all.slice(page * 2 - 2, page * 2),
                pagination: { next: all.length > page * 2 ? page + 1 : null },
              };
            },
            [`POST ${base}.json`]: ({ body }) => {
              if (there.rows.has(body.key)) return 422;
              there.set(body.key, body.value);
              return { response: {} };
            },
            [`PUT ${base}/{key}.json`]: ({ params, body }) => {
              there.set(params.key!, body.value);
              return { response: {} };
            },
            [`DELETE ${base}/{key}.json`]: ({ params }) => (there.delete(params.key!) ? { ok: true } : 404),
          },
          signedIn,
        ),
      },
    };
  },
  "1password"() {
    const there = new Shelf();
    const base = "/v1/vaults/v1/items";
    type Field = { id: string; value: string };
    const field = (fields: Field[]) => fields.find(({ id }) => id === "credential")!.value;
    return {
      connection: ["1password", { url: "https://connect.example.com", token }],
      target: { vault: "v1" },
      there,
      routes: {
        "connect.example.com": answers(
          {
            "GET /v1/vaults": () => [{ id: "v1", name: "Shop" }],
            [`GET ${base}`]: () => there.list.map(({ key, id }) => ({ id, title: key, category: "API_CREDENTIAL" })),
            [`GET ${base}/{id}`]: ({ params }) => {
              const title = there.byId(params.id!);
              return title
                ? {
                    id: params.id,
                    title,
                    vault: { id: "v1" },
                    category: "API_CREDENTIAL",
                    fields: [
                      { id: "notesPlain", type: "STRING", purpose: "NOTES", value: "by hand" },
                      { id: "credential", type: "CONCEALED", value: there.rows.get(title)!.value },
                    ],
                  }
                : 404;
            },
            [`POST ${base}`]: ({ body }) => {
              if (body.vault.id !== "v1") return 400;
              there.set(body.title, field(body.fields));
              return {};
            },
            [`PUT ${base}/{id}`]: ({ params, body }) => {
              if (body.id !== params.id || body.fields[0].value !== "by hand") return 400;
              there.set(body.title, field(body.fields));
              return {};
            },
            [`DELETE ${base}/{id}`]: ({ params }) => {
              there.delete(there.byId(params.id!)!);
              return undefined;
            },
          },
          signedIn,
        ),
      },
    };
  },
  infisical() {
    const there = new Shelf();
    const isOurs = (body: { workspaceId: string; environment: string; secretPath: string }) =>
      body.workspaceId === "p1" && body.environment === "prod" && body.secretPath === "/shop";
    type Row = { secretKey: string; secretValue: string };
    return {
      connection: ["infisical", { clientId: "app", clientSecret: token }],
      target: { project: "p1", path: "/shop" },
      there,
      isWrite: ({ method, url }: Request) => method !== "GET" && !url.includes("login"),
      routes: {
        "app.infisical.com": answers({
          "POST /api/v1/auth/universal-auth/login": ({ body }) =>
            body.clientSecret === token ? { accessToken: "jwt", expiresIn: 3600 } : 401,
          "GET /api/v3/secrets/raw": ({ query, request }) => {
            if (request.headers.get("authorization") !== "Bearer jwt") return 401;
            const own = { type: "personal", secretKey: "API_KEY", secretValue: "mine" };
            if (query.get("secretPath") !== "/shop" || query.get("viewSecretValue") !== "true") return 400;
            return {
              secrets: [
                own,
                ...there.list.map(({ key, value }) => ({ type: "shared", secretKey: key, secretValue: value })),
              ],
            };
          },
          "POST /api/v3/secrets/batch/raw": ({ body }) => {
            if (!isOurs(body) || body.secrets.some((one: Row) => there.rows.has(one.secretKey))) return 400;
            for (const one of body.secrets) there.set(one.secretKey, one.secretValue);
            return {};
          },
          "PATCH /api/v3/secrets/batch/raw": ({ body }) => {
            if (!isOurs(body) || !body.secrets.every((one: Row) => there.rows.has(one.secretKey))) return 400;
            for (const one of body.secrets) there.set(one.secretKey, one.secretValue);
            return {};
          },
          "DELETE /api/v3/secrets/batch/raw": ({ body }) => {
            if (!isOurs(body)) return 400;
            for (const one of body.secrets) there.delete(one.secretKey);
            return {};
          },
        }),
      },
    };
  },
  daytona() {
    const there = new Shelf();
    return {
      connection: ["daytona", { apiKey: token }],
      target: {},
      there,
      routes: {
        "app.daytona.io": answers(
          {
            "GET /api/api-keys/current": () => ({ name: "hirz" }),
            "GET /api/secret/paginated": ({ query }) => {
              const from = Number(query.get("cursor") ?? 0);
              return {
                items: there.list.slice(from, from + 2).map(({ key, id, at }) => ({ id, name: key, updatedAt: at })),
                total: there.rows.size,
                nextCursor: there.rows.size > from + 2 ? String(from + 2) : null,
              };
            },
            "POST /api/secret": ({ body }) => {
              if (there.rows.has(body.name)) return 409;
              there.set(body.name, body.value);
              return json({}, 201);
            },
            "PATCH /api/secret/{id}": ({ params, body }) => {
              there.set(there.byId(params.id!)!, body.value);
              return {};
            },
            "DELETE /api/secret/{id}": ({ params }) => {
              there.delete(there.byId(params.id!)!);
              return undefined;
            },
          },
          signedIn,
        ),
      },
    };
  },
  devin() {
    const there = new Shelf();
    const base = "/v3/organizations/org-1/secrets";
    return {
      connection: ["devin", { organization: "org-1", token }],
      target: {},
      there,
      routes: {
        "api.devin.ai": answers(
          {
            [`GET ${base}`]: ({ query }) => {
              const from = Number(query.get("after") ?? 0);
              const own = { secret_id: "me", key: "API_KEY", secret_type: "key-value", access_type: "personal" };
              const all = [
                own,
                ...there.list.map(({ key, id, at }) => ({
                  secret_id: id,
                  key,
                  secret_type: "key-value",
                  access_type: "org",
                  created_at: at,
                  updated_at: null,
                })),
              ];
              const more = all.length > from + 2;
              return {
                items: all.slice(from, from + 2),
                has_next_page: more,
                end_cursor: more ? String(from + 2) : null,
              };
            },
            [`POST ${base}`]: ({ body }) => {
              if (there.rows.has(body.key) || body.type !== "key-value" || !body.is_sensitive) return 409;
              there.set(body.key, body.value);
              return {};
            },
            [`DELETE ${base}/{id}`]: ({ params }) => {
              const key = there.byId(params.id!);
              return key && there.delete(key) ? {} : 404;
            },
          },
          signedIn,
        ),
      },
    };
  },
  ona() {
    const there = new Shelf();
    const at = "/api/gitpod.v1.";
    return {
      connection: ["ona", { token }],
      target: { project: "p1" },
      there,
      isWrite: ({ url }: Request) => /\/(Create|Update|Delete)/.test(url),
      routes: {
        "app.gitpod.io": answers(
          {
            [`POST ${at}IdentityService/GetAuthenticatedIdentity`]: () => ({ subject: { id: "user-1" } }),
            [`POST ${at}SecretService/ListSecrets`]: ({ body }) => {
              if (body.filter.scope.projectId !== "p1") return 400;
              const from = Number(body.pagination.token ?? 0);
              const all = [
                { id: "f", name: "API_KEY", filePath: "/etc/key" },
                ...there.list.map(({ key, id, at }) => ({ id, name: key, environmentVariable: true, updatedAt: at })),
              ];
              return {
                secrets: all.slice(from, from + 2),
                pagination: { nextToken: all.length > from + 2 ? String(from + 2) : "" },
              };
            },
            [`POST ${at}SecretService/CreateSecret`]: ({ body }) => {
              if (there.rows.has(body.name) || body.scope.projectId !== "p1" || !body.environmentVariable) return 409;
              there.set(body.name, body.value);
              return {};
            },
            [`POST ${at}SecretService/UpdateSecretValue`]: ({ body }) => {
              there.set(there.byId(body.secretId)!, body.value);
              return {};
            },
            [`POST ${at}SecretService/DeleteSecret`]: ({ body }) => {
              there.delete(there.byId(body.secretId)!);
              return {};
            },
          },
          signedIn,
        ),
      },
    };
  },
  convex() {
    const there = new Shelf();
    return {
      connection: ["convex", { url: "https://happy-otter-123.convex.cloud", key: "prod:happy|key" }],
      target: {},
      there,
      routes: {
        "happy-otter-123.convex.cloud": answers(
          {
            "GET /api/v1/list_environment_variables": () => ({ environmentVariables: there.values }),
            "POST /api/v1/update_environment_variables": ({ body }) => {
              for (const { name, value } of body.changes)
                if (value === null) there.delete(name);
                else there.set(name, value);
              return new Response("");
            },
          },
          withToken("prod:happy|key", "authorization", "Convex "),
        ),
      },
    };
  },
  camunda() {
    const there = new Shelf();
    const base = "/clusters/c1/secrets";
    return {
      connection: ["camunda", { clientId: "app", clientSecret: token }],
      target: { cluster: "c1" },
      there,
      isWrite: ({ method, url }: Request) => method !== "GET" && !url.includes("oauth"),
      routes: {
        "login.cloud.camunda.io": answers({
          "POST /oauth/token": ({ body }) =>
            body.client_secret === token && body.audience === "api.cloud.camunda.io"
              ? { access_token: "jwt", expires_in: 3600 }
              : json({ error: "access_denied" }, 401),
        }),
        "api.cloud.camunda.io": answers(
          {
            "GET /clusters": () => [{ uuid: "c1", name: "Shop" }],
            [`GET ${base}`]: () => there.values,
            [`POST ${base}`]: ({ body }) => {
              if (there.rows.has(body.secretName)) return 409;
              there.set(body.secretName, body.secretValue);
              return "OK";
            },
            [`PUT ${base}/{key}`]: ({ params, body }) => {
              there.set(params.key!, body.secretValue);
              return "OK";
            },
            [`DELETE ${base}/{key}`]: ({ params }) => (there.delete(params.key!) ? "OK" : 404),
          },
          withToken("jwt"),
        ),
      },
    };
  },
  "keeper-password-manager"() {
    const there = new Shelf();
    const results = new Map<string, object>();
    /** Reads the command with a real shell, which splits words the same way. */
    const words = (command: string) =>
      new TextDecoder()
        .decode(
          Bun.spawnSync(["bash", "-c", `f() { printf '%s\\0' "$@"; }; f ${command.replaceAll("$BASE64", "\\$BASE64")}`])
            .stdout,
        )
        .split("\0")
        .slice(0, -1);
    const run = (command: string): unknown => {
      const [verb, ...rest] = words(command);
      const option = (name: string) => rest[rest.indexOf(name) + 1]!;
      const value = () => Buffer.from(rest.at(-1)!.replace("password=$BASE64:", ""), "base64").toString();
      if (verb === "whoami") return { user: "ada@example.com" };
      if (verb === "ls")
        return [
          { type: "folder", uid: "f2", name: "API_KEY" },
          ...there.list.map(({ key, id }) => ({ type: "record", uid: id, name: key })),
        ];
      if (verb === "get")
        return { fields: [{ type: "password", value: [there.rows.get(there.byId(rest.at(-1)!)!)!.value] }] };
      if (verb === "record-add" && option("--folder") === "FOLDER") there.set(option("--title"), value());
      else if (verb === "record-update") there.set(there.byId(option("--record"))!, value());
      else if (verb === "rm") there.delete(there.byId(rest.at(-1)!)!);
      else throw new Error(command);
      return null;
    };
    return {
      connection: ["keeper-password-manager", { url: "https://keeper.example.com", apiKey: token }],
      target: { folder: "FOLDER" },
      there,
      isWrite: (_: Request, body: string) => /"(record-|rm )/.test(body),
      routes: {
        "keeper.example.com": answers(
          {
            "POST /api/v2/executecommand-async": ({ body }) => {
              const id = `r${results.size}`;
              results.set(id, { status: "success", command: "x", data: run(body.command) });
              return json({ success: true, request_id: id, status: "queued" }, 202);
            },
            "GET /api/v2/status/{id}": () => ({ success: true, status: "completed" }),
            "GET /api/v2/result/{id}": ({ params }) => results.get(params.id!) ?? 404,
          },
          withToken(token, "api-key", ""),
        ),
      },
    };
  },
  zabbix() {
    const there = new Shelf();
    return {
      connection: ["zabbix", { url: "https://zabbix.example.com", token }],
      target: { host: "10084", hidden: false },
      there,
      isWrite: (_: Request, body: string) => /usermacro\.(create|update|delete)/.test(body),
      routes: {
        "zabbix.example.com": answers(
          {
            "POST /api_jsonrpc.php": ({ body: { method, params } }) => {
              const good = (result: unknown) => ({ jsonrpc: "2.0", id: 1, result });
              const bad = (data: string) => ({ jsonrpc: "2.0", id: 1, error: { code: -32602, data } });
              const name = (macro: string) => macro.slice(2, -1);
              if (method === "host.get") return good([{ hostid: "10084", name: "Shop" }]);
              if (method === "usermacro.get")
                return good([
                  { hostmacroid: "x", macro: '{$API_KEY:"disk"}', value: "9", type: "0" },
                  ...there.list.map(({ key, id, value }) => ({
                    hostmacroid: id,
                    macro: `{$${key}}`,
                    value,
                    type: "0",
                  })),
                ]);
              if (method === "usermacro.create") {
                if (params.hostid !== "10084" || there.rows.has(name(params.macro))) return bad("Already exists.");
                there.set(name(params.macro), params.value);
              }
              if (method === "usermacro.update") there.set(there.byId(params.hostmacroid)!, params.value);
              if (method === "usermacro.delete") there.delete(there.byId(params[0])!);
              return good({});
            },
          },
          signedIn,
        ),
      },
    };
  },
} satisfies StandIns;
