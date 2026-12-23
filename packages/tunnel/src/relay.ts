import { randomBytes } from "node:crypto";
import type { Server, ServerWebSocket, WebSocketHandler } from "bun";
import { readTicket } from "./ticket";

/**
 * Brings two web sockets together: one of a gateway, which nobody can call,
 * and one of a server that looks for it. What passes is encrypted between the
 * two. A relay sees which gateway is asked, when, and how much.
 */
export type RelayData = {
  relay:
    | { use: "serve"; instance: string; until: number }
    | { use: "ask"; instance: string; id: string }
    | { use: "answer"; id: string };
  pair?: ServerWebSocket<RelayData>;
};
type Peer = ServerWebSocket<RelayData>;
/** Messages that may wait until the gateway has come, and how long. */
const [mostWaiting, longestWait] = [4, 5000];

export function makeRelay(secret: string, onGateway: (instance: string) => unknown = () => {}) {
  const gateways = new Map<string, Peer>();
  const asking = new Map<string, { peer?: Peer; instance: string; waiting: Buffer[]; timer: Timer }>();
  const beat = setInterval(() => {
    for (const peer of gateways.values())
      if (peer.data.relay.use === "serve" && peer.data.relay.until * 1000 < Date.now()) peer.close(4401, "ticket");
      else peer.send(".");
  }, 5000);
  beat.unref();
  const giveUp = (id: string) => {
    const one = asking.get(id);
    if (!one) return;
    asking.delete(id);
    clearTimeout(one.timer);
    one.peer?.close(4404, "away");
  };
  const websocket: WebSocketHandler<RelayData> = {
    // A side that is gone without a word is noticed after this many seconds.
    idleTimeout: 8,
    maxPayloadLength: 66_000,
    backpressureLimit: 8 * 1024 * 1024,
    closeOnBackpressureLimit: true,
    open(peer) {
      const { relay } = peer.data;
      if (relay.use === "serve") {
        const before = gateways.get(relay.instance);
        gateways.set(relay.instance, peer);
        before?.close(4000, "replaced");
        onGateway(relay.instance);
      } else if (relay.use === "ask") {
        const one = asking.get(relay.id);
        const gateway = gateways.get(relay.instance);
        if (!one || !gateway) return peer.close(4404, "away");
        one.peer = peer;
        gateway.send(relay.id);
      } else {
        const one = asking.get(relay.id);
        if (!one?.peer) return peer.close(4404, "gone");
        asking.delete(relay.id);
        clearTimeout(one.timer);
        [peer.data.pair, one.peer.data.pair] = [one.peer, peer];
        for (const message of one.waiting) peer.send(message);
      }
    },
    message(peer, message) {
      const { relay, pair } = peer.data;
      if (pair) return void (pair.send(message) === 0 && peer.close(4413, "full"));
      const one = relay.use === "ask" && asking.get(relay.id);
      if (one && one.waiting.length < mostWaiting) one.waiting.push(Buffer.from(message));
      else peer.close(4400, "early");
    },
    close(peer) {
      const { relay, pair } = peer.data;
      if (relay.use === "serve") {
        if (gateways.get(relay.instance) === peer) gateways.delete(relay.instance);
      } else if (pair) pair.close(1000);
      else if (relay.use === "ask") giveUp(relay.id);
    },
  };
  return {
    websocket,
    /** Whether the request was for the relay, and if so what to say when it did not become a web socket. */
    take(request: Request, server: Server<RelayData>): Response | undefined | false {
      const { pathname } = new URL(request.url);
      const use = /^\/v1\/relay\/(serve|ask|answer)$/.exec(pathname)?.[1];
      if (!use) return false;
      const no = (status: number) => new Response(null, { status });
      const { headers } = request;
      const ticket = readTicket(secret, headers.get("authorization"), use === "ask" ? "ask" : "serve");
      if (!ticket) return no(401);
      const { instance, until } = ticket;
      let relay: RelayData["relay"];
      if (use === "serve") relay = { use, instance, until };
      else if (use === "ask") {
        if (!gateways.has(instance)) return no(404);
        const id = randomBytes(16).toString("base64url");
        asking.set(id, { instance, waiting: [], timer: setTimeout(() => giveUp(id), longestWait) });
        relay = { use, instance, id };
      } else {
        const id = headers.get("x-hirz-connection") ?? "";
        if (asking.get(id)?.instance !== instance) return no(404);
        relay = { use: "answer", id };
      }
      return server.upgrade(request, { data: { relay } }) ? undefined : no(426);
    },
    stop() {
      clearInterval(beat);
      for (const peer of gateways.values()) peer.close(1001, "stopping");
    },
  };
}
