import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, part, rest } from "../http";
import { oneByOne, pages, syncing } from "../sync";

export function devinConnection({ organization, token }: ConnectionSettings<"devin">, send: Fetch) {
  const base = `https://api.devin.ai/v3/organizations/${part(organization)}`;
  const api = rest("Devin", base, bearer(token), send);
  return {
    api,
    async check() {
      await api("GET", "/secrets?first=1");
      return organization;
    },
  };
}
type Devin = ReturnType<typeof devinConnection>;
type Secret = {
  secret_id: string;
  key: string | null;
  secret_type: string;
  access_type: string;
  created_at: number | string;
  updated_at: number | string | null;
};

export const devinSync = syncing<Devin, "devin">("devin", {
  place({ api }) {
    const add = (key: string, value: string) =>
      api("POST", "/secrets", { type: "key-value", key, value, is_sensitive: true, note: "Kept in step by Hirz" });
    const remove = (id: string) => api("DELETE", `/secrets/${part(id)}`);
    return {
      read: async () =>
        (
          await pages<Secret, string>(async (after) => {
            const answer = await api("GET", `/secrets?first=200${after ? `&after=${part(after)}` : ""}`);
            return { items: answer.items, next: answer.has_next_page ? answer.end_cursor : null };
          })
        )
          .filter(({ key, access_type }) => key && access_type === "org")
          .map((one) => ({
            key: one.key!,
            ref: one.secret_id,
            mark: `${one.secret_id} ${one.updated_at ?? one.created_at}`,
            fixed: one.secret_type !== "key-value",
          })),
      apply: oneByOne({
        // Devin cannot change a secret and does not take a name twice. A run that ends in between is put right by the next.
        async write(key, value, was) {
          if (was) await remove(was.ref!);
          await add(key, value);
        },
        remove: ({ ref }) => remove(ref!),
      }),
    };
  },
});
