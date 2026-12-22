import { answers, withToken } from "./stand-in";

type Secret = { raw: string | null; computed: string | null; note: string };
/** Doppler as its documentation tells it, with short pages so that nothing beyond the first is forgotten. */
export function doppler(state: {
  environments: { id: string; name: string }[];
  configs: { name: string; environment: string; root: boolean; secrets: Record<string, Partial<Secret>> }[];
}) {
  const token = "dp.sa.test";
  const cut = <T>(list: T[], query: URLSearchParams) => {
    const [page, size] = [Number(query.get("page") ?? 1), Number(query.get("per_page") ?? 20)];
    return list.slice((page - 1) * size, page * size);
  };
  const config = (query: URLSearchParams) =>
    query.get("project") === "shop" ? state.configs.find(({ name }) => name === query.get("config")) : undefined;
  return {
    connection: ["doppler", { token }] as ["doppler", object] as never,
    routes: {
      "api.doppler.com": answers(
        {
          "GET /v3/me": () => ({ name: "hirz", workplace: { name: "Acme" } }),
          "GET /v3/projects": ({ query }) => ({ projects: cut([{ id: "shop", name: "shop" }], query) }),
          "GET /v3/projects/project": ({ query }) =>
            query.get("project") === "shop" ? { project: { id: "shop", name: "shop", description: "The shop" } } : 404,
          "GET /v3/environments": ({ query }) => ({ environments: cut(state.environments, query) }),
          "GET /v3/configs": ({ query }) => ({ configs: cut(state.configs, query) }),
          "GET /v3/configs/config/secrets": ({ query }) => {
            const found = config(query);
            if (!found) return 404;
            const own = { DOPPLER_PROJECT: "shop", DOPPLER_ENVIRONMENT: found.environment, DOPPLER_CONFIG: found.name };
            return {
              secrets: {
                ...Object.fromEntries(
                  Object.entries(own).map(([name, value]) => [name, { raw: value, computed: value, note: "" }]),
                ),
                ...Object.fromEntries(
                  Object.entries(found.secrets).map(([name, secret]) => [
                    name,
                    { computed: secret.raw, note: "", ...secret },
                  ]),
                ),
              },
            };
          },
          "GET /v3/configs/config/tokens": ({ query }) => ({
            tokens: query.get("config") === "prd" ? [{ name: "server", slug: "a" }] : [],
          }),
          "GET /v3/configs/config/syncs": () => 404,
          "GET /v3/webhooks": () => ({ webhooks: [{ url: "https://hooks.example.com/abc?key=hidden" }] }),
          "GET /v3/projects/project/members": ({ query }) => ({
            members: cut([{ type: "workplace_user", slug: "ada" }], query),
          }),
        },
        withToken(token),
      ),
    },
  };
}
