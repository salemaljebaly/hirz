import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, part, rest } from "../http";
import { type Choice, oneByOne, pages, syncing } from "../sync";

export function buildkiteConnection({ organization, token }: ConnectionSettings<"buildkite">, send: Fetch) {
  const base = `https://api.buildkite.com/v2/organizations/${part(organization)}`;
  const api = rest("Buildkite", base, bearer(token), send);
  const all = <T>(path: string) =>
    pages<T, number>(async (page = 1) => {
      const items = await api<T[]>("GET", `${path}?per_page=100&page=${page}`);
      return { items, next: items.length === 100 ? page + 1 : null };
    });
  return { api, all, check: async () => (await api("GET", "")).name as string };
}
type Buildkite = ReturnType<typeof buildkiteConnection>;
type Secret = { id: string; key: string; updated_at: string };

export const buildkiteSync = syncing<Buildkite, "buildkite">("buildkite", {
  place({ api, all }, { cluster }) {
    const base = `/clusters/${part(cluster)}/secrets`;
    return {
      read: async () =>
        (await all<Secret>(base)).map(({ id, key, updated_at }) => ({ key, ref: id, mark: updated_at })),
      apply: oneByOne({
        write: (key, value, was) =>
          was ? api("PUT", `${base}/${was.ref}/value`, { value }) : api("POST", base, { key, value }),
        remove: ({ ref }) => api("DELETE", `${base}/${ref}`),
      }),
    };
  },
  choices: {
    cluster: async ({ all }) =>
      (await all<{ id: string; name: string }>("/clusters")).map(
        ({ id, name }): Choice => ({ value: id, label: name }),
      ),
  },
});
