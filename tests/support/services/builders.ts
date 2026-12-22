import { answers, Shelf, type StandIns, withToken } from "./stand-in";

const token = "service-token";
const signedIn = withToken(token);
const basic = (user: string) => ({
  allowed: ({ headers }: Request) => headers.get("authorization") === `Basic ${btoa(`${user}:${token}`)}`,
});
const json = (body: object, status = 200) => Response.json(body, { status });

/** Code hosts, and what builds and ships code. */
export const builders = {
  gitlab() {
    const there = new Shelf();
    const base = "/api/v4/projects/7/variables";
    const shown = (key: string, value: string, environment_scope: string) => ({
      key,
      value,
      environment_scope,
      variable_type: "env_var",
      hidden: false,
    });
    const scoped = (query: URLSearchParams) => query.get("filter[environment_scope]") === "production";
    return {
      connection: ["gitlab", { token }],
      target: { project: "7", environment: "production" },
      there,
      routes: {
        "gitlab.com": answers(
          {
            "GET /api/v4/user": () => ({ username: "ada" }),
            // The same name counts for another environment too, with a value of its own.
            [`GET ${base}`]: () => [
              shown("API_KEY", "other", "*"),
              ...there.list.map(({ key, value }) => shown(key, value, "production")),
            ],
            [`POST ${base}`]: ({ body }) => {
              if (there.rows.has(body.key) || !body.raw || body.environment_scope !== "production") return 400;
              if (body.masked && (body.value.length < 8 || /\s/.test(body.value))) return 400;
              there.set(body.key, body.value);
              return json({}, 201);
            },
            [`PUT ${base}/{key}`]: ({ params, body, query }) => {
              if (!scoped(query)) return 409;
              if (body.masked && (body.value.length < 8 || /\s/.test(body.value))) return 400;
              there.set(params.key!, body.value);
              return {};
            },
            [`DELETE ${base}/{key}`]: ({ params, query }) =>
              !scoped(query) ? 409 : there.delete(params.key!) ? undefined : 404,
          },
          withToken(token, "private-token", ""),
        ),
      },
    };
  },
  bitbucket() {
    const there = new Shelf();
    const base = "/2.0/repositories/acme/shop/pipelines_config/variables";
    return {
      connection: ["bitbucket", { email: "ada@example.com", token }],
      target: { workspace: "acme", repository: "shop" },
      there,
      routes: {
        "api.bitbucket.org": answers(
          {
            "GET /2.0/user": () => ({ display_name: "Ada" }),
            [`GET ${base}`]: ({ query }) => {
              const from = Number(query.get("page") ?? 1) - 1;
              const more = there.rows.size > from * 2 + 2;
              return {
                values: there.list.slice(from * 2, from * 2 + 2).map(({ key, id }) => ({
                  uuid: `{${id}}`,
                  key,
                  secured: true,
                })),
                ...(more && { next: `https://api.bitbucket.org${base}?pagelen=100&page=${from + 2}` }),
              };
            },
            [`POST ${base}`]: ({ body }) => {
              if (there.rows.has(body.key) || !body.secured) return 409;
              there.set(body.key, body.value);
              return json({}, 201);
            },
            [`PUT ${base}/{id}`]: ({ params, body }) => {
              const key = there.byId(params.id!.slice(1, -1));
              if (!key || key !== body.key) return 400;
              there.set(key, body.value);
              return {};
            },
            [`DELETE ${base}/{id}`]: ({ params }) => {
              there.delete(there.byId(params.id!.slice(1, -1))!);
              return undefined;
            },
          },
          basic("ada@example.com"),
        ),
      },
    };
  },
  "azure-devops"() {
    const there = new Shelf();
    const latest = () => `${Math.max(0, ...there.list.map(({ revision }) => revision))} ${there.rows.size}`;
    const references = [{ name: "shop", projectReference: { id: "p", name: "Shop" } }];
    return {
      connection: ["azure-devops", { organization: "acme", token }],
      target: { project: "Shop", group: "5" },
      there,
      routes: {
        "dev.azure.com": answers(
          {
            "GET /acme/_apis/connectionData": () => ({ authenticatedUser: { providerDisplayName: "Ada" } }),
            "GET /acme/Shop/_apis/distributedtask/variablegroups/5": () => ({
              id: 5,
              name: "shop",
              type: "Vsts",
              modifiedOn: latest(),
              variables: Object.fromEntries(there.list.map(({ key }) => [key, { value: null, isSecret: true }])),
              variableGroupProjectReferences: references,
            }),
            "PUT /acme/_apis/distributedtask/variablegroups/5": ({ body }) => {
              if (body.name !== "shop" || body.variableGroupProjectReferences.length !== 1) return 400;
              const old = there.values;
              there.replace(
                Object.fromEntries(
                  Object.entries<{ value: string | null }>(body.variables).map(([key, { value }]) => [
                    key,
                    value ?? old[key] ?? "",
                  ]),
                ),
              );
              return {};
            },
          },
          basic(""),
        ),
      },
    };
  },
  circleci() {
    const there = new Shelf();
    const base = "/api/v2/project/gh/acme/shop/envvar";
    return {
      connection: ["circleci", { token }],
      target: { project: "gh/acme/shop" },
      there,
      routes: {
        "circleci.com": answers(
          {
            "GET /api/v2/me": () => ({ login: "ada" }),
            [`GET ${base}`]: ({ query }) => {
              const from = Number(query.get("page-token") ?? 0);
              return {
                items: there.list
                  .slice(from, from + 2)
                  .map(({ key, value, at }) => ({ name: key, value: `xxxx${value.slice(-4)}`, "created-at": at })),
                next_page_token: there.rows.size > from + 2 ? String(from + 2) : null,
              };
            },
            [`POST ${base}`]: ({ body }) => {
              there.set(body.name, body.value);
              return json({}, 201);
            },
            [`DELETE ${base}/{key}`]: ({ params }) => (there.delete(params.key!) ? {} : 404),
          },
          withToken(token, "circle-token", ""),
        ),
      },
    };
  },
  buildkite() {
    const there = new Shelf();
    const base = "/v2/organizations/acme";
    const secrets = `${base}/clusters/c1/secrets`;
    return {
      connection: ["buildkite", { organization: "acme", token }],
      target: { cluster: "c1" },
      there,
      routes: {
        "api.buildkite.com": answers(
          {
            [`GET ${base}`]: () => ({ name: "Acme" }),
            [`GET ${secrets}`]: () => there.list.map(({ key, id, at }) => ({ id, key, updated_at: at })),
            [`POST ${secrets}`]: ({ body }) => {
              if (there.rows.has(body.key)) return 422;
              there.set(body.key, body.value);
              return json({}, 201);
            },
            [`PUT ${secrets}/{id}/value`]: ({ params, body }) => {
              there.set(there.byId(params.id!)!, body.value);
              return undefined;
            },
            [`DELETE ${secrets}/{id}`]: ({ params }) => {
              there.delete(there.byId(params.id!)!);
              return undefined;
            },
          },
          signedIn,
        ),
      },
    };
  },
  jenkins() {
    const there = new Shelf();
    const base = "/job/teams/job/shop/credentials/store/folder/domain/_";
    const read = (xml: string, tag: string) =>
      new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`)
        .exec(xml)![1]!
        .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(code));
    return {
      connection: ["jenkins", { url: "https://jenkins.example.com/", user: "ada", token }],
      target: { folder: "teams/shop" },
      there,
      routes: {
        "jenkins.example.com": answers(
          {
            "GET /me/api/json": () => ({ id: "ada" }),
            [`GET ${base}/api/json`]: () => ({
              credentials: [
                { id: "deploy", typeName: "SSH Username with private key" },
                ...there.list.map(({ key }) => ({ id: key, typeName: "Secret text" })),
              ],
            }),
            [`POST ${base}/createCredentials`]: ({ text, request }) => {
              if (request.headers.get("content-type") !== "application/xml") return 415;
              if (there.rows.has(read(text, "id"))) return 409;
              there.set(read(text, "id"), read(text, "secret"));
              return "";
            },
            [`POST ${base}/credential/{key}/config.xml`]: ({ params, text }) => {
              if (!there.rows.has(params.key!)) return 404;
              there.set(params.key!, read(text, "secret"));
              return "";
            },
            [`DELETE ${base}/credential/{key}/config.xml`]: ({ params }) => (there.delete(params.key!) ? "" : 404),
          },
          basic("ada"),
        ),
      },
    };
  },
  teamcity() {
    const there = new Shelf();
    const base = "/app/rest/projects/id:Shop/parameters";
    return {
      connection: ["teamcity", { url: "https://teamcity.example.com", token }],
      target: { project: "Shop" },
      there,
      routes: {
        "teamcity.example.com": answers(
          {
            "GET /app/rest/users/current": () => ({ username: "ada" }),
            [`GET ${base}`]: () => ({
              property: [
                { name: "API_KEY_OF_PARENT", inherited: true },
                ...there.list.map(({ key }) => ({ name: key })),
              ],
            }),
            [`PUT ${base}/{key}`]: ({ params, body }) => {
              if (!body.type.rawValue.startsWith("password")) return 400;
              there.set(params.key!, body.value.replaceAll("%%", "%"));
              return {};
            },
            [`DELETE ${base}/{key}`]: ({ params }) => (there.delete(params.key!) ? undefined : 404),
          },
          signedIn,
        ),
      },
    };
  },
  "travis-ci"() {
    const there = new Shelf();
    /** What the shell makes of `export NAME=value`. */
    const shell = (text: string) =>
      new TextDecoder().decode(Bun.spawnSync(["bash", "-c", `X=${text}; printf %s "$X"`]).stdout);
    return {
      connection: ["travis-ci", { token }],
      target: { repository: "acme/shop" },
      there,
      routes: {
        "api.travis-ci.com": answers(
          {
            "GET /user": () => ({ login: "ada" }),
            "GET /repo/{slug}/env_vars": ({ params }) =>
              params.slug === "acme/shop"
                ? {
                    env_vars: [
                      { id: "b", name: "API_KEY", public: false, branch: "main" },
                      ...there.list.map(({ key, id }) => ({ id, name: key, public: false, branch: null })),
                    ],
                  }
                : 404,
            "POST /repo/{slug}/env_vars": ({ body, request }) => {
              if (request.headers.get("travis-api-version") !== "3" || body["env_var.public"]) return 400;
              there.set(body["env_var.name"], shell(body["env_var.value"]));
              return json({}, 201);
            },
            "PATCH /repo/{slug}/env_var/{id}": ({ params, body }) => {
              there.set(there.byId(params.id!)!, shell(body["env_var.value"]));
              return {};
            },
            "DELETE /repo/{slug}/env_var/{id}": ({ params }) => {
              there.delete(there.byId(params.id!)!);
              return undefined;
            },
          },
          withToken(token, "authorization", "token "),
        ),
      },
    };
  },
  "octopus-deploy"() {
    const there = new Shelf();
    let version = 1;
    let print = "";
    const elsewhere = {
      Id: "e",
      Name: "API_KEY",
      Value: null,
      Type: "Sensitive",
      IsSensitive: true,
      Scope: { Environment: ["Environments-2"] },
    };
    return {
      connection: ["octopus-deploy", { url: "https://octopus.example.com", apiKey: token }],
      target: { space: "Spaces-1", project: "Projects-1", environment: "Environments-1" },
      there,
      routes: {
        "octopus.example.com": answers(
          {
            "GET /api/users/me": () => ({ DisplayName: "Ada" }),
            "GET /api/Spaces-1/projects/Projects-1": () => ({ VariableSetId: "variableset-1" }),
            "GET /api/Spaces-1/variables/variableset-1": () => {
              // A change by hand counts as a new version too.
              const now = JSON.stringify(there.list);
              if (print && print !== now) version++;
              print = now;
              return {
                Id: "variableset-1",
                Version: version,
                Variables: [
                  elsewhere,
                  ...there.list.map(({ key, id }) => ({
                    ...elsewhere,
                    Id: id,
                    Name: key,
                    Scope: { Environment: ["Environments-1"] },
                  })),
                ],
              };
            },
            "PUT /api/Spaces-1/variables/variableset-1": ({ body }) => {
              if (body.Version !== version) return 409;
              const other = body.Variables.find((one: { Id?: string }) => one.Id === "e");
              if (other?.Scope.Environment[0] !== "Environments-2") return 400;
              const old = there.values;
              const rows = body.Variables.filter((one: object) => one !== other);
              there.replace(
                Object.fromEntries(
                  rows.map((one: { Name: string; Value: string | null }) => [
                    one.Name,
                    one.Value === null ? old[one.Name]! : one.Value.replaceAll("##{", "#{"),
                  ]),
                ),
              );
              return {};
            },
          },
          withToken(token, "x-octopus-apikey", ""),
        ),
      },
    };
  },
  "terraform-cloud"() {
    const there = new Shelf();
    const base = "/api/v2/workspaces/ws-1/vars";
    return {
      connection: ["terraform-cloud", { token }],
      target: { workspace: "ws-1" },
      there,
      routes: {
        "app.terraform.io": answers(
          {
            "GET /api/v2/account/details": () => ({ data: { attributes: { username: "ada" } } }),
            [`GET ${base}`]: () => ({
              data: [
                { id: "t", type: "vars", attributes: { key: "API_KEY", category: "terraform" } },
                ...there.list.map(({ key, id, revision }) => ({
                  id,
                  type: "vars",
                  attributes: { key, category: "env", value: null, sensitive: true, "version-id": `v${revision}` },
                })),
              ],
            }),
            [`POST ${base}`]: ({ body: { data }, request }) => {
              if (request.headers.get("content-type") !== "application/vnd.api+json") return 415;
              if (data.type !== "vars" || !data.attributes.sensitive || data.attributes.category !== "env") return 422;
              there.set(data.attributes.key, data.attributes.value);
              return json({}, 201);
            },
            [`PATCH ${base}/{id}`]: ({ params, body: { data } }) => {
              if (data.id !== params.id) return 422;
              there.set(there.byId(params.id!)!, data.attributes.value);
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
  spacelift() {
    const there = new Shelf();
    return {
      connection: ["spacelift", { account: "acme", keyId: "key", keySecret: token }],
      target: { stack: "shop" },
      there,
      isWrite: (_: Request, body: string) => /Config(Add|Delete)/.test(body),
      routes: {
        "acme.app.spacelift.io": answers({
          "POST /graphql": ({ body: { query, variables }, request }) => {
            if (query.includes("apiKeyUser"))
              return variables.secret === token
                ? { data: { apiKeyUser: { jwt: "jwt", validUntil: Math.floor(Date.now() / 1000) + 3600 } } }
                : { data: null, errors: [{ message: "unauthorized" }] };
            if (request.headers.get("authorization") !== "Bearer jwt") return 401;
            if (query.includes("viewer")) return { data: { viewer: { id: "key", name: "Ada" } } };
            if (variables.at !== "shop") return { data: { stack: null } };
            if (query.includes("stackConfigAdd")) {
              if (!variables.config.writeOnly) return 400;
              there.set(variables.config.id, variables.config.value);
              return { data: { stackConfigAdd: { id: variables.config.id } } };
            }
            if (query.includes("stackConfigDelete")) {
              there.delete(variables.id);
              return { data: { stackConfigDelete: { id: variables.id } } };
            }
            const file = { id: "API_KEY", type: "FILE_MOUNT", checksum: "f" };
            const config = there.list.map(({ key, revision }) => ({
              id: key,
              type: "ENVIRONMENT_VARIABLE",
              checksum: `c${revision}`,
            }));
            return { data: { stack: { config: [file, ...config] } } };
          },
        }),
      },
    };
  },
  "trigger-dev"() {
    const there = new Shelf();
    const base = "/api/v1/projects/proj_1/envvars/prod";
    return {
      connection: ["trigger-dev", { token }],
      target: { project: "proj_1", hidden: false },
      there,
      routes: {
        "api.trigger.dev": answers(
          {
            "GET /api/v2/whoami": () => ({ email: "ada@example.com" }),
            [`GET ${base}`]: () => there.list.map(({ key, value }) => ({ name: key, value, isSecret: false })),
            [`POST ${base}/import`]: ({ body }) => {
              if (!body.override) return 400;
              for (const [key, value] of Object.entries<string>(body.variables)) there.set(key, value);
              return { success: true };
            },
            [`PUT ${base}/{key}`]: ({ params, body }) => {
              there.set(params.key!, body.value);
              return { success: true };
            },
            [`DELETE ${base}/{key}`]: ({ params }) => (there.delete(params.key!) ? { success: true } : 404),
          },
          signedIn,
        ),
      },
    };
  },
  windmill() {
    const there = new Shelf();
    const base = "/api/w/acme/variables";
    return {
      connection: ["windmill", { workspace: "acme", token }],
      target: { folder: "f/shop" },
      there,
      routes: {
        "app.windmill.dev": answers(
          {
            "GET /api/w/acme/users/whoami": () => ({ email: "ada@example.com" }),
            [`GET ${base}/list`]: ({ query }) =>
              query.get("path_start") !== "f/shop/"
                ? 400
                : [
                    { path: "f/shop/deeper/API_KEY", is_secret: true },
                    ...there.list.map(({ key }) => ({ path: `f/shop/${key}`, is_secret: true })),
                  ],
            [`GET ${base}/get_value/f/shop/{key}`]: ({ params }) => {
              const row = there.rows.get(params.key!);
              return row ? json(row.value as never) : 404;
            },
            [`POST ${base}/create`]: ({ body }) => {
              const key = body.path.replace("f/shop/", "");
              if (there.rows.has(key) || !body.is_secret) return 400;
              there.set(key, body.value);
              return new Response(body.path, { status: 201 });
            },
            [`POST ${base}/update/f/shop/{key}`]: ({ params, body }) => {
              there.set(params.key!, body.value);
              return `variable ${params.key} updated`;
            },
            [`DELETE ${base}/delete/f/shop/{key}`]: ({ params }) =>
              there.delete(params.key!) ? `variable ${params.key} deleted` : 404,
          },
          signedIn,
        ),
      },
    };
  },
  rundeck() {
    const there = new Shelf();
    const base = "/api/41/storage/keys/project/shop";
    return {
      connection: ["rundeck", { url: "https://rundeck.example.com", token }],
      target: { path: "project/shop" },
      there,
      routes: {
        "rundeck.example.com": answers(
          {
            "GET /api/41/user/info": () => ({ login: "ada" }),
            [`GET ${base}`]: () => ({
              path: "keys/project/shop",
              type: "directory",
              resources: [
                { path: "keys/project/shop/more", type: "directory" },
                ...there.list.map(({ key, at }) => ({
                  path: `keys/project/shop/${key}`,
                  type: "file",
                  name: key,
                  meta: { "Rundeck-data-type": "password", "Rundeck-content-modify-time": at },
                })),
              ],
            }),
            [`POST ${base}/{key}`]: ({ params, text, request }) => {
              if (request.headers.get("content-type") !== "application/x-rundeck-data-password") return 415;
              if (there.rows.has(params.key!)) return 409;
              there.set(params.key!, text);
              return json({}, 201);
            },
            [`PUT ${base}/{key}`]: ({ params, text }) => {
              there.set(params.key!, text);
              return {};
            },
            [`DELETE ${base}/{key}`]: ({ params }) => (there.delete(params.key!) ? undefined : 404),
          },
          withToken(token, "x-rundeck-auth-token", ""),
        ),
      },
    };
  },
} satisfies StandIns;
