import type { ConnectionSettings } from "@hirz/contracts";
import { issuing } from "../credentials";
import { bearer, type Fetch, orNone, part, renewing, rest, slashless, trusting } from "../http";

export function apiConnectConnection(settings: ConnectionSettings<"ibm-api-connect">, send: Fetch) {
  const { user, password, realm, clientId, clientSecret } = settings;
  const base = slashless(settings.url);
  const call = trusting(send, settings.ca);
  const signIn = renewing(async () => {
    const answer = await rest(
      "IBM API Connect",
      base,
      {},
      call,
    )("POST", "/token", {
      username: user,
      password,
      realm,
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "password",
    });
    return { token: answer.access_token as string, until: Date.now() + (answer.expires_in ?? 3600) * 1000 };
  });
  const api = rest("IBM API Connect", base, async () => bearer((await signIn()).token), call);
  return { api, check: async () => (await signIn()) && user };
}
type ApiConnect = ReturnType<typeof apiConnectConnection>;

export const apiConnectDynamic = issuing<ApiConnect, "ibm-api-connect">("ibm-api-connect", {
  naming: { dash: true },
  issuer({ api }, { organization, catalog, consumer, app }) {
    const at = `/apps/${[organization, catalog, consumer, app].map(part).join("/")}/credentials`;
    return {
      async issue({ name }) {
        const { client_id, client_secret } = await api("POST", at, { name, title: name });
        return { fields: { clientId: client_id, clientSecret: client_secret } };
      },
      remove: ({ name }) => orNone(api("DELETE", `${at}/${part(name)}`)),
    };
  },
});
