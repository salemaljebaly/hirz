import { rotating } from "../credentials";
import { orNone, part } from "../http";
import type { supabaseConnection } from "../services/supabase";

type Supabase = ReturnType<typeof supabaseConnection>;
type Key = { id: string; name: string; api_key: string };
export const supabaseRotation = rotating<Supabase, "supabase-api-key">("supabase-api-key", {
  rotor({ api }, { project, type }) {
    const at = `/projects/${part(project)}/api-keys`;
    return {
      how: "keys",
      find: async (name) => (await api<Key[]>("GET", at)).filter((one) => one.name === name).map(({ id }) => ({ id })),
      async make(name) {
        const { id, api_key } = await api<Key>("POST", `${at}?reveal=true`, {
          type,
          name,
          description: "Made by Hirz",
          ...(type === "secret" && { secret_jwt_template: { role: "service_role" } }),
        });
        return { fields: { apiKey: api_key }, handle: { id } };
      },
      remove: ({ id }) => orNone(api("DELETE", `${at}/${part(String(id))}`)),
    };
  },
  choices: { project: ({ list }) => list("/projects") },
});
