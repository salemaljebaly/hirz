import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, part, rest } from "../http";
import { oneByOne, syncing } from "../sync";

export function netlifyConnection({ token }: ConnectionSettings<"netlify">, send: Fetch) {
  const api = rest("Netlify", "https://api.netlify.com/api/v1", bearer(token), send);
  return { api, check: async () => (await api("GET", "/user")).email as string };
}
type Netlify = ReturnType<typeof netlifyConnection>;
type Value = { id: string; value?: string; context: string };
type Variable = { key: string; values: Value[]; updated_at: string; is_secret?: boolean };

export const netlifySync = syncing<Netlify, "netlify">("netlify", {
  place({ api }, { account, site, context, readable }) {
    const base = `/accounts/${part(account)}/env`;
    const inSite = site ? `?site_id=${part(site)}` : "";
    // A value for every context cannot be hidden at Netlify.
    const secret = !readable && context !== "all";
    let seen = new Map<string, Variable>();
    return {
      async read() {
        const all = await api<Variable[]>("GET", base + inSite);
        seen = new Map(all.map((one) => [one.key, one]));
        return all.flatMap(({ key, values, updated_at, is_secret }) => {
          const here = values.find((one) => one.context === context);
          return here ? [{ key, mark: updated_at, ...(!is_secret && { value: here.value ?? "" }) }] : [];
        });
      },
      apply: oneByOne({
        write: (key, value) =>
          seen.has(key)
            ? api("PATCH", `${base}/${part(key)}${inSite}`, { context, value })
            : api("POST", base + inSite, [
                {
                  key,
                  values: [{ value, context }],
                  ...(secret && { is_secret: true, scopes: ["builds", "functions", "runtime"] }),
                },
              ]),
        remove({ key }) {
          const { values } = seen.get(key)!;
          const here = values.find((one) => one.context === context)!;
          return api("DELETE", `${base}/${part(key)}${values.length > 1 ? `/value/${here.id}` : ""}${inSite}`);
        },
      }),
    };
  },
  choices: {
    account: async ({ api }) =>
      (await api<{ id: string; name: string }[]>("GET", "/accounts")).map(({ id, name }) => ({
        value: id,
        label: name,
      })),
    site: async ({ api }, { account }) =>
      (await api<{ id: string; name: string; account_id: string }[]>("GET", "/sites?per_page=100"))
        .filter((site) => !account || site.account_id === account)
        .map(({ id, name }) => ({ value: id, label: name })),
  },
});
