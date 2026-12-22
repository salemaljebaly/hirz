import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, part, rest } from "../http";
import { type Choice, oneByOne, syncing } from "../sync";

export function humanitecConnection({ organization, token }: ConnectionSettings<"humanitec">, send: Fetch) {
  const api = rest("Humanitec", `https://api.humanitec.io/orgs/${part(organization)}`, bearer(token), send);
  const all = async (path: string): Promise<Choice[]> =>
    (await api<{ id: string; name: string }[]>("GET", path)).map(({ id, name }) => ({ value: id, label: name }));
  return { api, all, check: async () => (await api("GET", "")).name as string };
}
type Humanitec = ReturnType<typeof humanitecConnection>;
type Value = { key: string; source: "app" | "env"; updated_at: string; secret_version?: string | null };

export const humanitecSync = syncing<Humanitec, "humanitec">("humanitec", {
  place({ api }, { app, environment }) {
    const base = `/apps/${part(app)}${environment ? `/envs/${part(environment)}` : ""}/values`;
    return {
      read: async () =>
        (await api<Value[]>("GET", base))
          // An environment also shows what it gets from its app.
          .filter(({ source }) => source === (environment ? "env" : "app"))
          .map(({ key, updated_at, secret_version }) => ({ key, mark: `${updated_at} ${secret_version ?? ""}` })),
      apply: oneByOne({
        write: (key, value, was) =>
          was
            ? api("PATCH", `${base}/${part(key)}`, { value })
            : api("POST", base, { key, value, is_secret: true, description: "Kept in step by Hirz" }),
        remove: ({ key }) => api("DELETE", `${base}/${part(key)}`),
      }),
    };
  },
  choices: {
    app: ({ all }) => all("/apps"),
    environment: ({ all }, { app = "" }) => all(`/apps/${part(app)}/envs`),
  },
});
