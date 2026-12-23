import type { ConnectionSettings } from "@hirz/contracts";
import { basic, bearer, type Fetch, part, renewing, rest, slashless } from "../http";
import { named, oneByOne, syncing } from "../sync";

export function databricksConnection(settings: ConnectionSettings<"databricks">, send: Fetch) {
  const { url, clientId, clientSecret } = settings;
  const signInAs = async (id: string, secret: string) => {
    const form = new URLSearchParams({ grant_type: "client_credentials", scope: "all-apis" });
    const open = rest("Databricks", slashless(url), basic(id, secret), send);
    const answer = await open("POST", "/oidc/v1/token", form);
    return { token: answer.access_token as string, until: Date.now() + answer.expires_in * 1000 };
  };
  const signIn = renewing(() => signInAs(clientId, clientSecret));
  const api = rest("Databricks", `${slashless(url)}/api/2.0`, async () => bearer((await signIn()).token), send);
  return { api, signIn: signInAs, check: async () => (await api("GET", "/preview/scim/v2/Me")).displayName as string };
}
type Databricks = ReturnType<typeof databricksConnection>;
type Secret = { key: string; last_updated_timestamp: number };

export const databricksSync = syncing<Databricks, "databricks">("databricks", {
  place({ api }, { scope }) {
    return {
      read: async () =>
        ((await api<{ secrets?: Secret[] }>("GET", `/secrets/list?scope=${part(scope)}`)).secrets ?? []).map(
          ({ key, last_updated_timestamp }) => ({ key, mark: String(last_updated_timestamp) }),
        ),
      apply: oneByOne({
        write: (key, value) => api("POST", "/secrets/put", { scope, key, string_value: value }),
        remove: ({ key }) => api("POST", "/secrets/delete", { scope, key }),
      }),
    };
  },
  choices: {
    scope: async ({ api }) =>
      named(
        ((await api("GET", "/secrets/scopes/list")).scopes ?? [])
          .filter(({ backend_type }: { backend_type: string }) => backend_type !== "AZURE_KEYVAULT")
          .map(({ name }: { name: string }) => name),
      ),
  },
});
