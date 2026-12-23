import { hkdfSync } from "node:crypto";
import type { Settings } from "@hirz/config";
import { gatewayInstances, gateways } from "@hirz/db";
import { type Fetch, ProviderError, type Reach } from "@hirz/providers";
import { door, keyPairOf, newTicket, TunnelError } from "@hirz/tunnel";
import { and, eq, ne, sql } from "drizzle-orm";
import type { Services } from "./context";
import { portOf, sendTo } from "./outside";

export type Way = { orgId: string; gatewayId: string | null };
/** Seconds without a sign of life after which a gateway counts as gone. */
export const silent = 60;
export const relaySecret = ({ HIRZ_RELAY_SECRET: own, HIRZ_SESSION_SECRET: other }: Settings) =>
  own ?? Buffer.from(hkdfSync("sha256", other, "", "hirz/relay/v1", 32)).toString("base64url");

/** How a service is reached: straight from here, or through a gateway inside its network. */
export async function wayOf(services: Services, { orgId, gatewayId }: Way): Promise<{ send: Fetch; reach: Reach }> {
  if (!gatewayId) return { send: services.send, reach: services.reach };
  const { system, keys, settings } = services;
  const [gateway] = await system.select().from(gateways).where(eq(gateways.id, gatewayId));
  if (!gateway) throw new ProviderError("The gateway", 400, "no_gateway", "Its gateway is gone.");
  const me = keyPairOf(await keys.openFor(system, orgId, gateway.sealed, { gateway: gateway.id }));
  // Asked for again with every connection, because gateways come and go.
  const ways = async () => {
    const rows = await system
      .select()
      .from(gatewayInstances)
      .where(
        and(
          eq(gatewayInstances.gatewayId, gateway.id),
          ne(gatewayInstances.relay, ""),
          sql`${gatewayInstances.seenAt} > now() - ${silent} * interval '1 second'`,
        ),
      )
      .orderBy(sql`random()`);
    return rows.map(({ id, relay, publicKey }) => ({
      relay,
      publicKey,
      ticket: newTicket(relaySecret(settings), "ask", id, 60),
    }));
  };
  const reach: Reach = async (host, port) => {
    try {
      return await door(ways, me, { host, port });
    } catch (error) {
      if (!(error instanceof TunnelError)) throw error;
      const { code, message } = error;
      const words = code === "away" ? `The gateway ${gateway.name} is offline.` : message;
      throw new ProviderError("The gateway", code === "refused" ? 400 : 0, "unreachable", words);
    }
  };
  const send: Fetch = async (input, init = {}) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    const at = await reach(url.hostname.replace(/^\[|\]$/g, ""), portOf(url));
    // The place is there for this request only.
    return sendTo(request, init, at, { keepalive: false });
  };
  return { send, reach };
}
