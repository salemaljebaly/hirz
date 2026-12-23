import { createServer, type Socket } from "node:net";
import { kinds, Line, TunnelError, Wire } from "./line";
import type { KeyPair } from "./noise";

/** One running gateway, and what it takes to speak with it. */
export type Way = { relay: string; ticket: string; publicKey: Buffer };
export type Goal = { host: string; port: number };

/** A connection to a place behind the first gateway that gets there. */
export async function ask(ways: Way[], me: KeyPair, goal: Goal): Promise<Line> {
  let problem = new TunnelError("away", "No gateway is online.");
  for (const { relay, ticket, publicKey } of ways) {
    let wire: Wire | undefined;
    try {
      wire = await Wire.open(relay, "ask", { authorization: `Bearer ${ticket}` }, 3);
      const line = await Line.ask(wire, me, publicKey, 3);
      line.send(kinds.open, Buffer.from(JSON.stringify(goal)));
      const { kind, body } = await line.next(12);
      if (kind === kinds.fine) return line;
      const { code, message } = JSON.parse(body.toString());
      throw new TunnelError(code, message);
    } catch (error) {
      wire?.close();
      const next = error instanceof TunnelError ? error : new TunnelError("away", "The gateway does not answer.");
      // One that got further says more than one that is not there.
      if (next.code !== "away" || problem.code === "away") problem = next;
    }
  }
  throw problem;
}

/** Seconds that a door stays open while nobody uses it. */
const idle = 30;
/**
 * A place on this machine that leads to a place behind a gateway, for drivers
 * that only know how to open a connection. The first connection is made
 * before the door is, so that whoever cannot get there hears why.
 */
export async function door(ways: () => Promise<Way[]>, me: KeyPair, goal: Goal): Promise<Goal> {
  let first: Line | undefined = await ask(await ways(), me, goal);
  let open = 0;
  let timer: Timer | undefined;
  const rest = () => {
    clearTimeout(timer);
    if (open) return;
    timer = setTimeout(() => {
      first?.wire.close();
      server.close();
    }, idle * 1000);
    timer.unref();
  };
  const server = createServer({ pauseOnConnect: true, allowHalfOpen: true }, (socket: Socket) => {
    open++;
    clearTimeout(timer);
    socket.on("error", () => {});
    socket.once("close", () => {
      open--;
      rest();
    });
    const ready = first && !first.wire.closed ? Promise.resolve(first) : ways().then((all) => ask(all, me, goal));
    first = undefined;
    ready.then((line) => line.carry(socket)).catch(() => socket.resetAndDestroy());
  });
  server.unref();
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  rest();
  return { host: "127.0.0.1", port: (server.address() as { port: number }).port };
}
