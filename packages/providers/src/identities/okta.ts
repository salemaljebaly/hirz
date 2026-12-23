import type { ConnectionSettings } from "@hirz/contracts";
import { rotating } from "../credentials";
import { basic, type Fetch, orNone, ProviderError, part, rest } from "../http";
import type { Choice } from "../sync";

export function oktaConnection({ domain, token }: ConnectionSettings<"okta">, send: Fetch) {
  const base = `https://${domain}`;
  const api = rest("Okta", `${base}/api/v1`, { authorization: `SSWS ${token}` }, send);
  return {
    api,
    /** Asks about a token that does not exist, which only somebody who signs in may do. */
    signIn: (id: string, secret: string) =>
      rest(
        "Okta",
        base,
        basic(id, secret),
        send,
      )("POST", "/oauth2/v1/introspect", new URLSearchParams({ token: "none" })),
    check: async () => (await api("GET", "/users/me")).profile.login as string,
  };
}
type Okta = ReturnType<typeof oktaConnection>;

type Secret = { id: string; client_secret: string; status: string };
export const oktaRotation = rotating<Okta, "okta-client-secret">("okta-client-secret", {
  rotor({ api, signIn }, { app }) {
    const at = `/apps/${part(app)}/credentials/secrets`;
    const all = async () => (await api<Secret[]>("GET", at)).map(({ id }) => id);
    return {
      how: "keys",
      all,
      find: async (_, before) => (await all()).filter((id) => !before.includes(id)).map((id) => ({ id })),
      async make() {
        const { credentials } = await api("GET", `/apps/${part(app)}`);
        const made = await api<Secret>("POST", at, { status: "ACTIVE" }).catch((error) => {
          if (!(error instanceof ProviderError && error.status === 400)) throw error;
          throw new ProviderError(
            "Okta",
            409,
            "no_room",
            "The app has two client secrets already. Take one away first.",
          );
        });
        const clientId = credentials.oauthClient.client_id as string;
        return { fields: { clientId, clientSecret: made.client_secret }, handle: { id: made.id } };
      },
      check: ({ clientId = "", clientSecret = "" }) => signIn(clientId, clientSecret),
      async remove({ id }) {
        const one = `${at}/${part(String(id))}`;
        // It deletes only what is off.
        await orNone(api("POST", `${one}/lifecycle/deactivate`)).catch((error) => {
          if (!(error instanceof ProviderError && error.status === 400)) throw error;
        });
        await orNone(api("DELETE", one));
      },
    };
  },
  choices: {
    app: async ({ api }) => {
      const all = await api<{ id: string; label: string; signOnMode: string }[]>("GET", "/apps?limit=200");
      return all
        .filter(({ signOnMode }) => signOnMode === "OPENID_CONNECT")
        .map(({ id, label }): Choice => ({ value: id, label }));
    },
  },
});
