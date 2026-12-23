import type { ConnectionSettings } from "@hirz/contracts";
import { rotating } from "../credentials";
import { bearer, type Fetch, ProviderError, part, renewing, rest } from "../http";
import { type Choice, pages } from "../sync";

export function auth0Connection({ domain, clientId, clientSecret }: ConnectionSettings<"auth0">, send: Fetch) {
  const base = `https://${domain}`;
  const token = (client_id: string, client_secret: string) =>
    rest(
      "Auth0",
      base,
      {},
      send,
    )("POST", "/oauth/token", {
      grant_type: "client_credentials",
      client_id,
      client_secret,
      audience: `${base}/api/v2/`,
    });
  const signIn = renewing(async () => {
    const answer = await token(clientId, clientSecret);
    return { token: answer.access_token as string, until: Date.now() + answer.expires_in * 1000 };
  });
  const api = rest("Auth0", `${base}/api/v2`, async () => bearer((await signIn()).token), send);
  return { api, token, own: clientId, check: async () => (await signIn()) && clientId };
}
type Auth0 = ReturnType<typeof auth0Connection>;

export const auth0Rotation = rotating<Auth0, "auth0-client-secret">("auth0-client-secret", {
  password: { length: 64 },
  rotor: ({ api, token }) => ({
    how: "turns",
    set: (client, client_secret) => api("PATCH", `/clients/${part(client)}`, { client_secret }),
    check: (client, secret) =>
      token(client, secret).catch((error) => {
        // An application that may not call this API has signed in all the same.
        const wrong = /invalid_client|access_denied/;
        if (!(error instanceof ProviderError && [400, 403].includes(error.status) && !wrong.test(error.code)))
          throw error;
      }),
    fields: (clientId, clientSecret) => ({ clientId, clientSecret }),
  }),
  choices: {
    accounts: async ({ api, own }) => {
      type Client = { client_id: string; name: string; global?: boolean };
      const all = await pages<Client, number>(async (page = 0) => {
        const items = await api("GET", `/clients?per_page=100&page=${page}&fields=client_id,name,global`);
        return { items, next: items.length === 100 ? page + 1 : null };
      });
      return all
        .filter(({ client_id, global }) => client_id !== own && !global)
        .map(({ client_id, name }): Choice => ({ value: client_id, label: name }));
    },
  },
});
