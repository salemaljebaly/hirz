import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, orNone, part, rest, slashless } from "../http";
import { type Choice, oneByOne, syncing, valuesOf } from "../sync";

export function onePasswordConnection({ url, token }: ConnectionSettings<"1password">, send: Fetch) {
  const api = rest("1Password", `${slashless(url)}/v1`, bearer(token), send);
  const vaults = () => api<{ id: string; name: string }[]>("GET", "/vaults");
  return { api, vaults, check: async () => (await vaults())[0]?.name ?? "1Password Connect" };
}
type OnePassword = ReturnType<typeof onePasswordConnection>;
type Field = { id: string; value?: string; purpose?: string; type: string; label?: string };
type Item = { id: string; title: string; category: string; fields?: Field[] };
/** An item of ours holds one value. In an item that somebody else made, it is the first hidden one. */
const holder = (item: Item) =>
  item.fields?.find(({ id }) => id === "credential") ?? item.fields?.find(({ type }) => type === "CONCEALED");

export const onePasswordSync = syncing<OnePassword, "1password">("1password", {
  place({ api }, { vault }) {
    const base = `/vaults/${part(vault)}/items`;
    const get = (id: string) => api<Item>("GET", `${base}/${id}`);
    return {
      async read(wanted) {
        const all = await api<Item[]>("GET", base);
        const there = all.map(({ id, title }) => ({ key: title, ref: id }));
        return valuesOf(there, wanted, async ({ ref }) => {
          const item = await orNone(get(ref!));
          return item && (holder(item)?.value ?? "");
        });
      },
      apply: oneByOne({
        async write(title, value, was) {
          if (!was)
            return api("POST", base, {
              vault: { id: vault },
              title,
              category: "API_CREDENTIAL",
              tags: ["hirz"],
              fields: [{ id: "credential", type: "CONCEALED", label: "credential", value }],
            });
          const item = await get(was.ref!);
          const field = holder(item);
          const fields = field
            ? item.fields!.map((one) => (one === field ? { ...one, value } : one))
            : [...(item.fields ?? []), { id: "credential", type: "CONCEALED", label: "credential", value }];
          return api("PUT", `${base}/${item.id}`, { ...item, fields });
        },
        remove: ({ ref }) => api("DELETE", `${base}/${ref}`),
      }),
    };
  },
  choices: {
    vault: async ({ vaults }) => (await vaults()).map(({ id, name }): Choice => ({ value: id, label: name })),
  },
});
