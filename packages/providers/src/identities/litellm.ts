import type { ConnectionSettings } from "@hirz/contracts";
import { rotating } from "../credentials";
import { bearer, type Fetch, orNone, part, rest, slashless, trusting } from "../http";
import { named } from "../sync";

export function litellmConnection({ url, key, ca }: ConnectionSettings<"litellm">, send: Fetch) {
  const as = (key: string) => rest("LiteLLM", slashless(url), bearer(key), trusting(send, ca));
  const api = as(key);
  return { api, as, check: async () => (await api("GET", "/key/list?size=1")) && slashless(url) };
}
type LiteLlm = ReturnType<typeof litellmConnection>;

export const litellmRotation = rotating<LiteLlm, "litellm-api-key">("litellm-api-key", {
  rotor: ({ api, as }, { models, team, budget }) => ({
    how: "keys",
    async find(name) {
      const { keys = [] } = await api("GET", `/key/list?return_full_object=true&size=100&key_alias=${part(name)}`);
      return keys.some((one: { key_alias?: string }) => one.key_alias === name) ? [{ name }] : [];
    },
    async make(name) {
      const { key } = await api("POST", "/key/generate", {
        key_alias: name,
        models,
        ...(team && { team_id: team }),
        ...(budget && { max_budget: budget }),
      });
      return { fields: { apiKey: key }, handle: { name } };
    },
    check: ({ apiKey = "" }) => as(apiKey)("GET", "/models"),
    remove: ({ name }) => orNone(api("POST", "/key/delete", { key_aliases: [name] })),
  }),
  choices: {
    models: async ({ api }) => named((await api("GET", "/models")).data.map(({ id }: { id: string }) => id)),
  },
});
