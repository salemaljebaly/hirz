import type { ConnectionSettings } from "@hirz/contracts";
import { rotating } from "../credentials";
import { bearer, type Fetch, orNone, part, rest } from "../http";
import { type Choice, pages } from "../sync";

export function fireworksConnection({ account, apiKey }: ConnectionSettings<"fireworks">, send: Fetch) {
  const as = (key: string) =>
    rest("Fireworks AI", `https://api.fireworks.ai/v1/accounts/${part(account)}`, bearer(key), send);
  const api = as(apiKey);
  return { api, as, check: async () => (await api("GET", "")).displayName || account };
}
type Fireworks = ReturnType<typeof fireworksConnection>;

export const fireworksRotation = rotating<Fireworks, "fireworks-api-key">("fireworks-api-key", {
  rotor({ api, as }, { user }) {
    const at = `/users/${part(user)}/apiKeys`;
    return {
      how: "keys",
      async find(name) {
        const all = await pages<{ keyId: string; displayName: string }, string>(async (next = "") => {
          const answer = await api("GET", `${at}?pageSize=200&pageToken=${part(next)}`);
          return { items: answer.apiKeys ?? [], next: answer.nextPageToken };
        });
        return all.filter(({ displayName }) => displayName === name).map(({ keyId }) => ({ keyId }));
      },
      async make(name) {
        const { keyId, key } = await api("POST", at, { apiKey: { displayName: name } });
        return { fields: { apiKey: key }, handle: { keyId } };
      },
      check: ({ apiKey = "" }) => as(apiKey)("GET", ""),
      remove: ({ keyId }) => orNone(api("POST", `${at}:delete`, { keyId })),
    };
  },
  choices: {
    user: async ({ api }) => {
      const { users = [] } = await api("GET", "/users?pageSize=200");
      return users.map(
        (one: any): Choice => ({ value: one.name.split("/").at(-1), label: one.displayName || one.email }),
      );
    },
  },
});
