import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, rest } from "../http";
import { oneByOne, pages, syncing } from "../sync";

export function checklyConnection({ account, apiKey }: ConnectionSettings<"checkly">, send: Fetch) {
  const headers = { ...bearer(apiKey), "x-checkly-account": account };
  const api = rest("Checkly", "https://api.checklyhq.com/v1", headers, send);
  return { api, check: async () => (await api("GET", "/accounts/me")).name as string };
}
type Checkly = ReturnType<typeof checklyConnection>;
type Variable = { key: string; value: string; secret?: boolean };

export const checklySync = syncing<Checkly, "checkly">("checkly", {
  place({ api }, { hidden }) {
    return {
      read: async () =>
        (
          await pages<Variable, number>(async (page = 1) => {
            const items = await api<Variable[]>("GET", `/variables?limit=100&page=${page}`);
            return { items, next: items.length === 100 ? page + 1 : null };
          })
        ).map(({ key, value, secret }) => ({ key, value: secret ? undefined : value })),
      apply: oneByOne({
        write: (key, value, was) =>
          was
            ? api("PUT", `/variables/${key}`, { key, value, secret: hidden })
            : api("POST", "/variables", { key, value, secret: hidden }),
        remove: ({ key }) => api("DELETE", `/variables/${key}`),
      }),
    };
  },
});
