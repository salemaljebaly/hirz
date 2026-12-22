import { createHash } from "node:crypto";
import { answers, Shelf, type StandIns, withToken } from "./stand-in";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const token = "service-token";
const signedIn = withToken(token);
const variables = (there: Shelf) => there.list.map(({ key, value }) => ({ key, value }));

/** Places that run applications. */
export const platforms = {
  vercel() {
    const there = new Shelf();
    // One variable counts for two environments. Ours is only one of them.
    const shared = { targets: new Map([["SOMEBODY_ELSES", ["production", "preview"]]]) };
    const find = (id: string) => there.byId(id)!;
    return {
      connection: ["vercel", { token, team: "team_1" }],
      target: { project: "prj_1", environment: "production" },
      there,
      routes: {
        "api.vercel.com": answers(
          {
            "GET /v2/user": () => ({ user: { username: "ada" } }),
            "GET /v10/projects/prj_1/env": ({ query }) => {
              if (query.get("teamId") !== "team_1") return 403;
              const rows = there.list.map(({ key, id, at }) => ({
                id,
                key,
                type: "sensitive",
                value: "",
                target: shared.targets.get(key) ?? ["production"],
                updatedAt: Date.parse(at),
              }));
              const from = Number(query.get("until") ?? 0);
              const next = from + 2 < rows.length ? from + 2 : null;
              return {
                envs: [
                  ...rows.slice(from, from + 2),
                  { id: `p${from}`, key: "API_KEY", type: "plain", target: "preview" },
                ],
                pagination: { count: 2, next, prev: null },
              };
            },
            "POST /v10/projects/prj_1/env": ({ body }) => {
              if (there.rows.has(body.key) || body.type !== "sensitive" || body.target[0] !== "production") return 400;
              there.set(body.key, body.value);
              return Response.json({ created: {} }, { status: 201 });
            },
            "PATCH /v9/projects/prj_1/env/{id}": ({ params, body }) => {
              there.set(find(params.id!), body.value);
              return {};
            },
            "DELETE /v9/projects/prj_1/env/{id}": ({ params }) => {
              there.delete(find(params.id!));
              return {};
            },
          },
          signedIn,
        ),
      },
    };
  },
  netlify() {
    const there = new Shelf();
    /** API_KEY has a value in another context too, which has to stay. */
    const elsewhere = new Set(["SOMEBODY_ELSES"]);
    return {
      connection: ["netlify", { token }],
      target: { account: "acc", site: "site" },
      there,
      routes: {
        "api.netlify.com": answers(
          {
            "GET /api/v1/user": () => ({ email: "ada@example.com" }),
            "GET /api/v1/accounts/acc/env": ({ query }) =>
              query.get("site_id") === "site"
                ? there.list.map(({ key, id, at }) => ({
                    key,
                    is_secret: true,
                    updated_at: at,
                    values: [
                      { id, context: "production", value: "" },
                      ...(elsewhere.has(key) ? [{ id: "x", context: "dev", value: "d" }] : []),
                    ],
                  }))
                : 404,
            "POST /api/v1/accounts/acc/env": ({ body: [one] }) => {
              if (there.rows.has(one.key) || !one.is_secret || !one.scopes) return 422;
              there.set(one.key, one.values[0].value);
              return Response.json([], { status: 201 });
            },
            "PATCH /api/v1/accounts/acc/env/{key}": ({ params, body }) => {
              if (body.context !== "production") return 422;
              there.set(params.key!, body.value);
              return {};
            },
            "DELETE /api/v1/accounts/acc/env/{key}": ({ params }) => (there.delete(params.key!) ? undefined : 404),
          },
          signedIn,
        ),
      },
    };
  },
  render() {
    const there = new Shelf();
    return {
      connection: ["render", { apiKey: token }],
      target: { service: "srv-1" },
      there,
      routes: {
        "api.render.com": answers(
          {
            "GET /v1/owners": () => [{ cursor: "c", owner: { name: "Acme" } }],
            "GET /v1/services/srv-1/env-vars": () => variables(there).map((envVar) => ({ envVar, cursor: envVar.key })),
            "PUT /v1/services/srv-1/env-vars/{key}": ({ params, body }) => {
              there.set(params.key!, body.value);
              return { key: params.key, value: body.value };
            },
            "DELETE /v1/services/srv-1/env-vars/{key}": ({ params }) => (there.delete(params.key!) ? undefined : 404),
          },
          signedIn,
        ),
      },
    };
  },
  railway() {
    const there = new Shelf({ RAILWAY_SERVICE_ID: "s", SOMEBODY_ELSES: "theirs" });
    return {
      connection: ["railway", { token }],
      target: { project: "p", environment: "e", service: "s" },
      there,
      isWrite: (_: Request, body: string) => body.includes("mutation"),
      routes: {
        "backboard.railway.com": answers(
          {
            "POST /graphql/v2": ({ body: { query, variables } }) => {
              if (query.includes("me {")) return { data: null, errors: [{ message: "Not Authorized" }] };
              if (query.includes("projects(")) return { data: { projects: { edges: [] } } };
              const place = variables.input ?? variables;
              if (place.projectId !== "p" || place.environmentId !== "e" || place.serviceId !== "s")
                return { errors: [{ message: "Service not found" }] };
              if (query.includes("variables(")) return { data: { variables: there.values } };
              if (query.includes("variableCollectionUpsert")) {
                if (place.replace !== false || place.skipDeploys !== true) return 400;
                for (const [key, value] of Object.entries<string>(place.variables)) there.set(key, value);
                return { data: { variableCollectionUpsert: true } };
              }
              there.delete(place.name);
              return { data: { variableDelete: true } };
            },
          },
          signedIn,
        ),
      },
    };
  },
  flyio() {
    const there = new Shelf();
    const allowed = withToken("fm2_token", "authorization", "FlyV1 ");
    return {
      connection: ["flyio", { token: "fm2_token" }],
      target: { app: "shop" },
      there,
      isWrite: ({ method, url }: Request) => method !== "GET" && !url.includes("graphql"),
      routes: {
        "api.fly.io": answers({ "POST /graphql": () => ({ data: { apps: { nodes: [{ name: "shop" }] } } }) }, allowed),
        "api.machines.dev": answers(
          {
            "GET /v1/apps/shop/secrets": () => ({
              secrets: there.list.map(({ key, value }) => ({ name: key, digest: hash(value).slice(0, 16) })),
            }),
            "POST /v1/apps/shop/secrets": ({ body }) => {
              for (const [key, value] of Object.entries<string | null>(body.values))
                if (value === null) there.delete(key);
                else there.set(key, value);
              return {};
            },
          },
          allowed,
        ),
      },
    };
  },
  heroku() {
    const there = new Shelf();
    return {
      connection: ["heroku", { token }],
      target: { app: "shop" },
      there,
      routes: {
        "api.heroku.com": answers(
          {
            "GET /account": ({ request }) =>
              request.headers.get("accept")?.includes("version=3") ? { email: "ada@example.com" } : 406,
            "GET /apps/shop/config-vars": () => there.values,
            "PATCH /apps/shop/config-vars": ({ body }) => {
              for (const [key, value] of Object.entries<string | null>(body))
                if (value === null) there.delete(key);
                else there.set(key, value);
              return there.values;
            },
          },
          signedIn,
        ),
      },
    };
  },
  "digital-ocean-app-platform"() {
    const there = new Shelf();
    const seal = (value: string) => `EV[1:${hash(value)}]`;
    const spec = () => ({
      name: "shop",
      region: "fra",
      services: [
        {
          name: "web",
          image: { repository: "nginx" },
          envs: there.list.map(({ key, value }) => ({ key, value: seal(value), type: "SECRET", scope: "RUN_TIME" })),
        },
      ],
    });
    return {
      connection: ["digital-ocean", { token }],
      target: { app: "app-1", component: "web" },
      there,
      routes: {
        "api.digitalocean.com": answers(
          {
            "GET /v2/account": () => ({ account: { email: "ada@example.com" } }),
            "GET /v2/apps/app-1": () => ({ app: { id: "app-1", spec: spec() } }),
            "PUT /v2/apps/app-1": ({ body }) => {
              const [web] = body.spec.services;
              // Whatever is left out of the description is gone.
              if (body.spec.region !== "fra" || web.image.repository !== "nginx") return 400;
              const old = there.values;
              there.replace(
                Object.fromEntries(
                  web.envs.map(({ key, value }: { key: string; value: string }) => [
                    key,
                    value === seal(old[key] ?? "") ? old[key]! : value,
                  ]),
                ),
              );
              return { app: { spec: spec() } };
            },
          },
          signedIn,
        ),
      },
    };
  },
  "cloudflare-workers"() {
    const there = new Shelf();
    const base = "/client/v4/accounts/acc";
    return {
      connection: ["cloudflare", { account: "acc", token }],
      target: { script: "shop" },
      there,
      routes: {
        "api.cloudflare.com": answers(
          {
            [`GET ${base}`]: () => ({ success: true, result: { id: "acc", name: "Acme" } }),
            [`GET ${base}/tokens/verify`]: () => ({ success: true, result: { status: "active" } }),
            [`GET ${base}/workers/scripts/shop/secrets`]: () => ({
              result: there.list.map(({ key }) => ({ name: key, type: "secret_text" })),
            }),
            [`PATCH ${base}/workers/scripts/shop/secrets-bulk`]: ({ body, request }) => {
              if (request.headers.get("content-type") !== "application/merge-patch+json") return 415;
              for (const [key, one] of Object.entries<{ name: string; text: string } | null>(body.secrets))
                if (one) there.set(one.name, one.text);
                else there.delete(key);
              return { result: {} };
            },
          },
          signedIn,
        ),
      },
    };
  },
  "cloudflare-pages"() {
    const there = new Shelf();
    const base = "/client/v4/accounts/acc";
    return {
      connection: ["cloudflare", { account: "acc", token }],
      target: { project: "site", environment: "preview" },
      there,
      routes: {
        "api.cloudflare.com": answers(
          {
            [`GET ${base}`]: () => ({ result: { name: "Acme" } }),
            "GET /client/v4/user/tokens/verify": () => ({ result: { status: "active" } }),
            [`GET ${base}/pages/projects/site`]: () => ({
              result: {
                deployment_configs: {
                  production: { env_vars: { OTHER: { type: "plain_text", value: "x" } } },
                  preview: {
                    env_vars: Object.fromEntries(
                      there.list.map(({ key }) => [key, { type: "secret_text", value: "" }]),
                    ),
                  },
                },
              },
            }),
            [`PATCH ${base}/pages/projects/site`]: ({ body }) => {
              const { preview, production } = body.deployment_configs;
              if (production) return 400;
              for (const [key, one] of Object.entries<{ value: string } | null>(preview.env_vars))
                if (one) there.set(key, one.value);
                else there.delete(key);
              return { result: {} };
            },
          },
          signedIn,
        ),
      },
    };
  },
  "cloudflare-secrets-store"() {
    const there = new Shelf();
    const base = "/client/v4/accounts/acc";
    const secrets = `${base}/secrets_store/stores/st/secrets`;
    return {
      connection: ["cloudflare", { account: "acc", token }],
      target: { store: "st" },
      there,
      routes: {
        "api.cloudflare.com": answers(
          {
            [`GET ${base}`]: () => ({ result: { name: "Acme" } }),
            [`GET ${base}/tokens/verify`]: () => ({ result: {} }),
            [`GET ${secrets}`]: () => ({
              result: there.list.map(({ key, id, at }) => ({ id, name: key, modified: at, status: "active" })),
            }),
            [`POST ${secrets}`]: ({ body: [one] }) => {
              if (there.rows.has(one.name)) return 409;
              there.set(one.name, one.value);
              return { result: [] };
            },
            [`PATCH ${secrets}/{id}`]: ({ params, body }) => {
              there.set(there.byId(params.id!)!, body.value);
              return { result: {} };
            },
            [`DELETE ${secrets}/{id}`]: ({ params }) => {
              there.delete(there.byId(params.id!)!);
              return { result: {} };
            },
          },
          signedIn,
        ),
      },
    };
  },
  northflank() {
    const there = new Shelf();
    const files = { "/etc/app": { data: "x" } };
    return {
      connection: ["northflank", { token }],
      target: { project: "shop", group: "main" },
      there,
      routes: {
        "api.northflank.com": answers(
          {
            "GET /v1/projects": () => ({ data: { projects: [{ id: "shop", name: "Shop" }] }, pagination: {} }),
            "GET /v1/projects/shop/secrets/main": () => ({ data: { secrets: { variables: there.values, files } } }),
            "PATCH /v1/projects/shop/secrets/main": ({ body }) => {
              if (!body.secrets.files) return 400;
              there.replace(body.secrets.variables);
              return { data: {} };
            },
          },
          signedIn,
        ),
      },
    };
  },
  qovery() {
    const there = new Shelf();
    return {
      connection: ["qovery", { token }],
      target: { scope: "ENVIRONMENT", parent: "env-1" },
      there,
      routes: {
        "api.qovery.com": answers(
          {
            "GET /organization": () => ({ results: [{ id: "o", name: "Acme" }] }),
            "GET /variable": ({ query }) => {
              if (query.get("parent_id") !== "env-1" || query.get("scope") !== "ENVIRONMENT") return 400;
              const rows = there.list.map(({ key, id, at }) => ({
                id,
                key,
                value: null,
                is_secret: true,
                scope: "ENVIRONMENT",
                created_at: "2026-01-01T00:00:00Z",
                updated_at: at,
              }));
              return { results: [...rows, { id: "b", key: "QOVERY_X", value: "x", scope: "BUILT_IN" }] };
            },
            "POST /variable": ({ body }) => {
              if (there.rows.has(body.key) || !body.is_secret || body.variable_parent_id !== "env-1") return 409;
              there.set(body.key, body.value);
              return Response.json({}, { status: 201 });
            },
            "PUT /variable/{id}": ({ params, body }) => {
              if (there.byId(params.id!) !== body.key) return 400;
              there.set(body.key, body.value);
              return {};
            },
            "DELETE /variable/{id}": ({ params }) => (there.delete(there.byId(params.id!)!) ? undefined : 404),
          },
          withToken(token, "authorization", "Token "),
        ),
      },
    };
  },
  supabase() {
    const there = new Shelf({ SUPABASE_URL: "x", SOMEBODY_ELSES: "theirs" });
    const base = "/v1/projects/ref/secrets";
    return {
      connection: ["supabase", { token }],
      target: { project: "ref" },
      there,
      routes: {
        "api.supabase.com": answers(
          {
            "GET /v1/organizations": () => [{ id: "o", name: "Acme" }],
            [`GET ${base}`]: () =>
              there.list.map(({ key, value, at }) => ({ name: key, value: hash(value), updated_at: at })),
            [`POST ${base}`]: ({ body }) => {
              for (const { name, value } of body) there.set(name, value);
              return new Response(null, { status: 201 });
            },
            [`DELETE ${base}`]: ({ body }) => {
              for (const name of body) there.delete(name);
              return {};
            },
          },
          signedIn,
        ),
      },
    };
  },
} satisfies StandIns;
