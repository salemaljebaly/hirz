import { networkInterfaces } from "node:os";
import { gatewayInstances } from "@hirz/db";
import { makeRelay, type RelayData } from "@hirz/tunnel";
import { eq } from "drizzle-orm";
import type { Services } from "./core/context";
import type { Api } from "./core/server";
import { relaySecret } from "./core/way";
import { type LiveData, type Socket, takeLive } from "./modules/accounts/live";

/** Where other copies of the server find this one. */
function ownAddress(port: number) {
  const all = Object.values(networkInterfaces()).flatMap((list) => list ?? []);
  const found = all.find(({ internal, family }) => !internal && family === "IPv4") ?? all.find((one) => !one.internal);
  const host = found?.address ?? "127.0.0.1";
  return `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
}

/** Answers requests, and is the relay for gateways unless one runs on its own. */
export function listen(services: Services, http: Api["http"], port: number) {
  const { settings, system, log } = services;
  const relay = makeRelay(relaySecret(settings), (id) =>
    system
      .update(gatewayInstances)
      .set({ relay: ownAddress(server.port!) })
      .where(eq(gatewayInstances.id, id))
      .catch((error) => log.error("A gateway could not be noted", { gateway: id, error })),
  );
  /** Two kinds of web sockets come in at one port: those of gateways, and those of sessions. */
  const { websocket } = relay;
  const isLive = (peer: Peer): peer is Socket => "live" in peer.data;
  type Data = RelayData | LiveData;
  type Peer = Bun.ServerWebSocket<Data>;
  type Gateway = Bun.ServerWebSocket<RelayData>;
  const server: Bun.Server<Data> = Bun.serve<Data>({
    port,
    hostname: "0.0.0.0",
    idleTimeout: 60,
    fetch(request, self) {
      const live = takeLive(services, request, self as Bun.Server<LiveData>);
      if (live !== false) return live;
      const answer = settings.HIRZ_RELAY_URL ? false : relay.take(request, self as Bun.Server<RelayData>);
      return answer === false ? http.fetch(request, self) : answer;
    },
    websocket: {
      ...(websocket as object),
      // A statement may be long. What gateways send is never more than 64 KB.
      maxPayloadLength: 1024 * 1024,
      open: (peer) => (isLive(peer) ? peer.data.live.open(peer) : websocket.open?.(peer as Gateway)),
      message: (peer, message) =>
        isLive(peer) ? peer.data.live.message(message) : websocket.message?.(peer as Gateway, message as never),
      close: (peer, code, reason) =>
        isLive(peer) ? peer.data.live.closed() : websocket.close?.(peer as Gateway, code, reason),
    },
  });
  services.closing.push(async () => relay.stop());
  return server;
}
