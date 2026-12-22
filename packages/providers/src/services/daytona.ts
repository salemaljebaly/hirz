import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, part, rest, slashless } from "../http";
import { oneByOne, pages, syncing } from "../sync";

export function daytonaConnection({ url, apiKey }: ConnectionSettings<"daytona">, send: Fetch) {
  const api = rest("Daytona", slashless(url), bearer(apiKey), send);
  return { api, check: async () => (await api("GET", "/api-keys/current")).name as string };
}
type Daytona = ReturnType<typeof daytonaConnection>;
type Secret = { id: string; name: string; updatedAt: string };

export const daytonaSync = syncing<Daytona, "daytona">("daytona", {
  place: ({ api }) => ({
    read: async () =>
      (
        await pages<Secret, string>(async (cursor) => {
          const answer = await api("GET", `/secret/paginated?limit=100${cursor ? `&cursor=${part(cursor)}` : ""}`);
          return { items: answer.items, next: answer.nextCursor };
        })
      ).map(({ id, name, updatedAt }) => ({ key: name, ref: id, mark: updatedAt })),
    apply: oneByOne({
      write: (name, value, was) =>
        was ? api("PATCH", `/secret/${was.ref}`, { value }) : api("POST", "/secret", { name, value }),
      remove: ({ ref }) => api("DELETE", `/secret/${ref}`),
    }),
  }),
});
