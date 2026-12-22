import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, part, rest } from "../http";
import { type Choice, oneByOne, pages, syncing } from "../sync";

export function cloud66Connection({ token }: ConnectionSettings<"cloud-66">, send: Fetch) {
  const api = rest("Cloud 66", "https://app.cloud66.com/api/3", bearer(token), send);
  const all = <T>(path: string) =>
    pages<T, number>(async (page = 1) => {
      const { response, pagination } = await api("GET", `${path}?per_page=100&page=${page}`);
      return { items: response, next: pagination?.next };
    });
  const stacks = () => all<{ uid: string; name: string }>("/stacks.json");
  return { api, all, stacks, check: async () => (await stacks())[0]?.name ?? "Cloud 66" };
}
type Cloud66 = ReturnType<typeof cloud66Connection>;
type Variable = { key: string; value: string; readonly: boolean };

export const cloud66Sync = syncing<Cloud66, "cloud-66">("cloud-66", {
  place({ api, all }, { stack }) {
    const base = `/stacks/${part(stack)}/environments`;
    return {
      read: async () =>
        (await all<Variable>(`${base}.json`)).map(({ key, value, readonly }) => ({ key, value, fixed: readonly })),
      apply: oneByOne(
        {
          write: (key, value, was) =>
            was ? api("PUT", `${base}/${key}.json`, { value }) : api("POST", `${base}.json`, { key, value }),
          remove: ({ key }) => api("DELETE", `${base}/${key}.json`),
        },
        1,
      ),
    };
  },
  choices: {
    stack: async ({ stacks }) => (await stacks()).map(({ uid, name }): Choice => ({ value: uid, label: name })),
  },
});
