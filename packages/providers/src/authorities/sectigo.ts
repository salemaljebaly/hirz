import type { ConnectionSettings } from "@hirz/contracts";
import { ask, bearer, type Fetch, ProviderError, renewing, rest, soon } from "../http";
import { pages } from "../sync";
import { already, mainName, type Orders, ordering, type Progress, pemsIn, type RevokeReason } from "./authority";

const title = "Sectigo";
const signIn = "https://auth.sso.sectigo.com/auth/realms/apiclients/protocol/openid-connect/token";
export function sectigoConnection(settings: ConnectionSettings<"sectigo">, send: Fetch) {
  const { clientId, clientSecret, instance } = settings;
  const token = renewing(async () => {
    const body = new URLSearchParams({
      ...{ grant_type: "client_credentials", client_id: clientId, client_secret: clientSecret },
    });
    type Given = { access_token: string; expires_in: number };
    const given = await ask<Given>(title, () => send(signIn, { method: "POST", body, signal: soon() }));
    return { token: given.access_token, until: Date.now() + given.expires_in * 1000 };
  });
  const base = `https://admin.${instance}.sectigo.com/api`;
  const api = rest(title, base, async () => bearer((await token()).token), send);
  return {
    api,
    async check() {
      await api("GET", "/ssl/v3/types");
      return clientId;
    },
  };
}
type Sectigo = ReturnType<typeof sectigoConnection>;
type Entry = { sslId: number; status: string; comments?: string };
const codes: Record<RevokeReason, string> = {
  unspecified: "0",
  keyCompromise: "1",
  affiliationChanged: "3",
  superseded: "4",
  cessationOfOperation: "5",
  privilegeWithdrawn: "0",
};
const text = (response: Response) => response.text();
const comment = (token: string) => `Hirz ${token}`;

/** Its names are proven at Sectigo beforehand, so an order waits only for whoever approves there. */
export const sectigoOrders = ordering<Sectigo, "sectigo">("sectigo", {
  orders({ api }, { organization, profile }): Orders {
    return {
      async order(wish) {
        const { sslId } = await api<{ sslId: number }>("POST", "/ssl/v3/enroll", {
          ...{ orgId: Number(organization), certType: Number(profile), csr: wish.request, term: wish.days },
          ...{ subjAltNames: wish.names.join(","), comments: comment(wish.token) },
        });
        return { state: "waiting", reference: { id: sslId }, soon: true };
      },
      async find(wish) {
        const filter = encodeURIComponent(`commonName=${mainName(wish)}`);
        const size = 200;
        const all = await pages<Entry, number>(async (page = 0) => {
          const items = await api<Entry[]>("GET", `/ssl/v3?filter=${filter}&size=${size}&page=${page}`);
          return { items, next: items.length === size ? page + 1 : null };
        });
        const found = all.find(({ comments }) => comments?.includes(comment(wish.token)));
        return found && { state: "waiting", reference: { id: found.sslId }, soon: true };
      },
      async look(_, reference): Promise<Progress> {
        const { status } = await api<Entry>("GET", `/ssl/v3/${reference.id}`);
        if (/^(issued|downloaded)$/i.test(status)) {
          const headers = { accept: "*/*" };
          const pem = await api("GET", `/ssl/v3/collect/${reference.id}?format=x509`, undefined, {
            headers,
            read: text,
          });
          return { state: "done", reference, pems: pemsIn(pem) };
        }
        if (/^(declined|rejected|revoked|expired|invalid|deleted)$/i.test(status))
          return { state: "refused", problem: `${title} says that this order is ${status.toLowerCase()}.` };
        const says = `${title} says: ${status}.`;
        return { state: "waiting", reference, soon: /^(applied|approved)$/i.test(status), says };
      },
      revoke: ({ reference }, reason) =>
        already(
          api("POST", `/ssl/v3/revoke/${reference.id}`, { reason, reasonCode: codes[reason] }),
          ({ status }) => status === 400,
        ).then(async () => {
          const { status } = await api<Entry>("GET", `/ssl/v3/${reference.id}`);
          if (!/^revoked$/i.test(status))
            throw new ProviderError(title, 400, "not_revoked", `${title} did not revoke it. It says: ${status}.`);
        }),
    };
  },
  choices: {
    organization: async ({ api }) =>
      (await api<{ id: number; name: string }[]>("GET", "/organization/v1")).map(({ id, name }) => ({
        value: String(id),
        label: name,
      })),
    profile: async ({ api }) =>
      (await api<{ id: number; name: string }[]>("GET", "/ssl/v3/types")).map(({ id, name }) => ({
        value: String(id),
        label: name,
      })),
  },
});
