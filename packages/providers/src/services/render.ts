import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, part, rest } from "../http";
import { oneByOne, pages, syncing } from "../sync";

export function renderConnection({ apiKey }: ConnectionSettings<"render">, send: Fetch) {
  const api = rest("Render", "https://api.render.com/v1", bearer(apiKey), send);
  /** Each item carries the cursor behind it. */
  const all = <T>(path: string, field: string) =>
    pages<T, string>(async (cursor) => {
      const answer = await api<any[]>("GET", `${path}?limit=100${cursor ? `&cursor=${part(cursor)}` : ""}`);
      return { items: answer.map((one) => one[field]), next: answer.length === 100 ? answer.at(-1).cursor : null };
    });
  return { api, all, check: async () => (await all<{ name: string }>("/owners", "owner"))[0]?.name ?? "Render" };
}
type Render = ReturnType<typeof renderConnection>;
type Variable = { key: string; value: string };

export const renderSync = syncing<Render, "render">("render", {
  place({ api, all }, { service, group, deploy }) {
    const base = group ? `/env-groups/${part(group)}` : `/services/${part(service ?? "")}`;
    return {
      read: async () => {
        const found = group
          ? (await api<{ envVars: Variable[] }>("GET", base)).envVars
          : await all<Variable>(`${base}/env-vars`, "envVar");
        return found.map(({ key, value }) => ({ key, value }));
      },
      apply: oneByOne({
        write: (key, value) => api("PUT", `${base}/env-vars/${part(key)}`, { value }),
        remove: ({ key }) => api("DELETE", `${base}/env-vars/${part(key)}`),
        ...(deploy && !group && { finish: () => api("POST", `${base}/deploys`, {}) }),
      }),
    };
  },
  choices: {
    service: async ({ all }) =>
      (await all<{ id: string; name: string }>("/services", "service")).map(({ id, name }) => ({
        value: id,
        label: name,
      })),
    group: async ({ all }) =>
      (await all<{ id: string; name: string }>("/env-groups", "envGroup")).map(({ id, name }) => ({
        value: id,
        label: name,
      })),
  },
});
