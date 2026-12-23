import { randomBytes } from "node:crypto";
import type { Server, ServerWebSocket } from "bun";

type Side = "ask" | "answer";
type Data = { side: Side | "serve"; id: string; pair?: ServerWebSocket<Data>; waiting: Buffer[] };
type Peer = ServerWebSocket<Data>;
export type Seen = { side: Side; message: Buffer };

/**
 * A relay in the hands of an attacker. It takes everybody without a ticket,
 * keeps every byte that passes, and may do with each message what it likes.
 */
export function evilRelay() {
  const seen: Seen[] = [];
  const heads: string[] = [];
  const asking = new Map<string, Peer>();
  let gateway: Peer | undefined;
  const relay = {
    seen,
    heads,
    /** What goes on instead of a message. */
    twist: ({ message }: Seen, _place: number): Buffer[] => [message],
    /** Calls the gateway as if a server had asked, and lets us speak with it. */
    async call(): Promise<{ send(message: Buffer): void; heard: Buffer[]; closed: () => boolean }> {
      const id = randomBytes(16).toString("base64url");
      const heard: Buffer[] = [];
      let closed = false;
      const pair = {
        data: { waiting: [] },
        send: (message: Buffer) => heard.push(Buffer.from(message)),
        close: () => {
          closed = true;
        },
      } as unknown as Peer;
      asking.set(id, pair);
      gateway!.send(id);
      while (asking.has(id)) await Bun.sleep(5);
      return { send: (message) => pair.data.pair!.send(message), heard, closed: () => closed };
    },
    get hasGateway() {
      return !!gateway;
    },
    stop: () => server.stop(true),
    url: "",
  };
  let count = 0;
  const server: Server<Data> = Bun.serve<Data>({
    port: 0,
    fetch(request, self) {
      const side = new URL(request.url).pathname.split("/").at(-1) as Data["side"];
      heads.push(JSON.stringify([request.url, ...request.headers]));
      const id = request.headers.get("x-hirz-connection") ?? randomBytes(16).toString("base64url");
      return self.upgrade(request, { data: { side, id, waiting: [] } })
        ? undefined
        : new Response(null, { status: 400 });
    },
    websocket: {
      open(peer) {
        const { side, id } = peer.data;
        if (side === "serve") gateway = peer;
        else if (side === "ask") {
          asking.set(id, peer);
          gateway?.send(id);
        } else {
          const other = asking.get(id)!;
          asking.delete(id);
          [peer.data.pair, other.data.pair] = [other, peer];
          for (const message of other.data.waiting) peer.send(message);
        }
      },
      message(peer, data) {
        const { side, pair, waiting } = peer.data;
        if (side === "serve") return;
        const message = Buffer.from(data);
        const one = { side, message };
        seen.push(one);
        for (const next of relay.twist(one, count++)) pair ? pair.send(next) : waiting.push(next);
      },
      close: (peer) => peer.data.pair?.close(),
    },
  });
  relay.url = `http://127.0.0.1:${server.port}`;
  return relay;
}
