import type { ConnectionSettings } from "@hirz/contracts";
import { sha256 } from "@hirz/crypto";
import { bearer, type Fetch, ProviderError, part, rest } from "../http";
import { type Choice, syncing } from "../sync";

export function digitalOceanConnection({ token }: ConnectionSettings<"digital-ocean">, send: Fetch) {
  const api = rest("DigitalOcean", "https://api.digitalocean.com/v2", bearer(token), send);
  return { api, check: async () => (await api("GET", "/account")).account.email as string };
}
type DigitalOcean = ReturnType<typeof digitalOceanConnection>;
type Variable = { key: string; value?: string; scope?: string; type?: "GENERAL" | "SECRET" };
type Component = { name: string; envs?: Variable[] };
type Spec = Component & Partial<Record<(typeof parts)[number], Component[]>>;
const parts = ["services", "workers", "jobs", "static_sites", "functions"] as const;

export const digitalOceanSync = syncing<DigitalOcean, "digital-ocean-app-platform">("digital-ocean-app-platform", {
  place({ api }, { app, component }) {
    const base = `/apps/${part(app)}`;
    let spec: Spec;
    const holder = () => {
      const found = component ? parts.flatMap((kind) => spec[kind] ?? []).find((c) => c.name === component) : spec;
      if (!found)
        throw new ProviderError("DigitalOcean", 404, "no_component", `The app has no component "${component}".`);
      return found;
    };
    return {
      async read() {
        spec = (await api("GET", base)).app.spec;
        // A secret comes back sealed. The seal changes with the value, so it tells about changes.
        return (holder().envs ?? []).map(({ key, value = "", type }) =>
          type === "SECRET" ? { key, mark: sha256(value) } : { key, value },
        );
      },
      async apply(changes, done) {
        const from = holder();
        const left = (from.envs ?? []).filter(({ key }) => !changes.some((change) => change.key === key));
        const old = new Map(from.envs?.map((one) => [one.key, one]));
        const added = changes.flatMap((c): Variable[] =>
          c.kind === "write"
            ? [{ key: c.key, value: c.value, type: "SECRET", scope: old.get(c.key)?.scope ?? "RUN_AND_BUILD_TIME" }]
            : [],
        );
        from.envs = [...left, ...added];
        await api("PUT", base, { spec });
        for (const { key } of changes) done(key);
      },
    };
  },
  choices: {
    app: async ({ api }): Promise<Choice[]> =>
      ((await api("GET", "/apps?per_page=200")).apps ?? []).map((app: { id: string; spec: Spec }) => ({
        value: app.id,
        label: app.spec.name,
      })),
    async component({ api }, { app = "" }) {
      const { spec }: { spec: Spec } = (await api("GET", `/apps/${part(app)}`)).app;
      return parts.flatMap((kind) => (spec[kind] ?? []).map(({ name }) => ({ value: name, label: name })));
    },
  },
});
