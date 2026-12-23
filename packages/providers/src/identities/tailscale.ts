import type { ConnectionSettings } from "@hirz/contracts";
import { issuing } from "../credentials";
import { bearer, type Fetch, orNone, part, renewing, rest } from "../http";

export function tailscaleConnection(settings: ConnectionSettings<"tailscale">, send: Fetch) {
  const { clientId, clientSecret, tailnet } = settings;
  const base = "https://api.tailscale.com/api/v2";
  const open = rest("Tailscale", base, {}, send);
  const signIn = renewing(async () => {
    const form = new URLSearchParams({ client_id: clientId, client_secret: clientSecret });
    const answer = await open("POST", "/oauth/token", form);
    return { token: answer.access_token as string, until: Date.now() + answer.expires_in * 1000 };
  });
  const api = rest("Tailscale", base, async () => bearer((await signIn()).token), send);
  const keys = `/tailnet/${part(tailnet)}/keys`;
  return { api, keys, check: async () => (await signIn()) && clientId };
}
type Tailscale = ReturnType<typeof tailscaleConnection>;

export const tailscaleDynamic = issuing<Tailscale, "tailscale">("tailscale", {
  naming: { dash: true },
  issuer: ({ api, keys }, { tags, reusable, ephemeral, preauthorized }) => ({
    async issue({ name, until }) {
      const { id, key, expires } = await api("POST", keys, {
        capabilities: { devices: { create: { reusable, ephemeral, preauthorized, tags } } },
        expirySeconds: Math.ceil((until.getTime() - Date.now()) / 1000),
        description: name,
      });
      return { fields: { authKey: key }, handle: { id }, ...(expires && { until: new Date(expires) }) };
    },
    async remove({ name, handle }) {
      if (handle) return orNone(api("DELETE", `${keys}/${part(String(handle.id))}`));
      const { keys: all = [] } = await api("GET", `${keys}?all=true`);
      for (const { id } of all) {
        const one = await orNone(api("GET", `${keys}/${part(id)}`));
        if (one?.description === name) await orNone(api("DELETE", `${keys}/${part(id)}`));
      }
    },
  }),
});
