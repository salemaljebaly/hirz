import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, part, rest } from "../http";
import { syncing } from "../sync";

export function supabaseConnection({ token }: ConnectionSettings<"supabase">, send: Fetch) {
  const api = rest("Supabase", "https://api.supabase.com/v1", bearer(token), send);
  const list = async (path: string) =>
    (await api<{ id: string; name: string }[]>("GET", path)).map(({ id, name }) => ({ value: id, label: name }));
  return { api, list, check: async () => (await list("/organizations"))[0]?.label ?? "Supabase" };
}
type Supabase = ReturnType<typeof supabaseConnection>;

export const supabaseSync = syncing<Supabase, "supabase">("supabase", {
  place({ api }, { project }) {
    const base = `/projects/${part(project)}/secrets`;
    return {
      read: async () =>
        // What it calls value is a hash of the value.
        (await api<{ name: string; value: string; updated_at?: string }[]>("GET", base)).map((one) => ({
          key: one.name,
          mark: `${one.updated_at ?? ""} ${one.value}`,
          fixed: one.name.startsWith("SUPABASE_"),
        })),
      async apply(changes, done) {
        const writes = changes.filter((change) => change.kind === "write");
        const gone = changes.filter((change) => change.kind === "delete").map(({ key }) => key);
        if (writes.length)
          await api(
            "POST",
            base,
            writes.map(({ key, value }) => ({ name: key, value })),
          );
        for (const { key } of writes) done(key);
        if (gone.length) await api("DELETE", base, gone);
        for (const key of gone) done(key);
      },
    };
  },
  choices: { project: ({ list }) => list("/projects") },
});
