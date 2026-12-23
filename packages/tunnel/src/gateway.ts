import { connect } from "node:net";
import type { Goal } from "./ask";
import { kinds, Line, TunnelError, Wire } from "./line";
import { type KeyPair, newKeyPair } from "./noise";
import { allowed, type readRule } from "./rules";

/** What the server tells a gateway each time it says that it is there. */
export type Welcome = { instance: string; relay: string; ticket: string; serverKey: string };
export type Hello = { publicKey: string; connected: boolean; leaving: boolean };
type Options = {
  hello(hello: Hello): Promise<Welcome>;
  /** The server will not have this gateway any more. */
  isOver(error: unknown): boolean;
  rules: ReturnType<typeof readRule>[];
  log(text: string, problem?: boolean): void;
  /** Seconds between two signs of life, for tests. */
  every?: number;
};
/** Connections at the same time. More than that is not work. */
const most = 1000;

/**
 * The program inside a closed network. It opens no port. It calls the relay,
 * waits there, and for every connection that the server asks for it calls
 * once more. It listens only to the one server whose key it was told.
 */
export function startGateway(options: Options) {
  const { log } = options;
  const every = (options.every ?? 20) * 1000;
  const me: KeyPair = newKeyPair();
  const wires = new Set<Wire>();
  let welcome: Welcome | undefined;
  let control: Wire | undefined;
  let made = 0;
  let stopped = false;
  let wake: () => void = () => {};
  const rest = (ms: number) =>
    new Promise<void>((done) => {
      const timer = setTimeout(done, ms);
      wake = () => {
        clearTimeout(timer);
        done();
      };
    });
  const say = (leaving = false) =>
    options.hello({
      publicKey: me.publicKey.toString("base64"),
      connected: !!control && !control.closed,
      leaving,
    });

  async function answer({ relay, ticket, serverKey }: Welcome, id: string) {
    if (wires.size >= most) return;
    let wire: Wire | undefined;
    try {
      wire = await Wire.open(relay, "answer", { authorization: `Bearer ${ticket}`, "x-hirz-connection": id });
      wires.add(wire);
      const line = await Line.answer(wire, me, Buffer.from(serverKey, "base64"), 5);
      // Only the server itself can have written this: its keys for this connection are a moment old.
      const { kind, body } = await line.next(5);
      if (kind !== kinds.open) throw new Error("Something else came first.");
      const goal: Goal = JSON.parse(body.toString());
      try {
        const socket = await reach(await allowed(options.rules, goal), goal);
        log(`Connected to ${goal.host}:${goal.port}`);
        const kept = wire;
        socket.once("close", () => wires.delete(kept));
        line.send(kinds.fine);
        line.carry(socket);
      } catch (error) {
        const { code = "unreachable", message } = error as TunnelError;
        log(message, true);
        line.send(kinds.no, Buffer.from(JSON.stringify({ code, message })));
        wires.delete(wire);
        // The answer has to get out first. The other side hangs up.
        const late = wire;
        setTimeout(() => late.close(), 5000).unref();
      }
    } catch {
      if (wire) wires.delete(wire);
      wire?.close();
    }
  }
  const reach = (address: string, { host, port }: Goal) =>
    new Promise<ReturnType<typeof connect>>((done, fail) => {
      const socket = connect({ host: address, port, allowHalfOpen: true, noDelay: true });
      const no = () => {
        socket.destroy();
        fail(new TunnelError("unreachable", `The gateway cannot reach ${host}:${port}.`));
      };
      const timer = setTimeout(no, 8000);
      socket.once("error", no);
      socket.once("connect", () => {
        clearTimeout(timer);
        socket.off("error", no);
        socket.pause();
        done(socket);
      });
    });

  async function call(to: Welcome) {
    const wire = await Wire.open(to.relay, "serve", { authorization: `Bearer ${to.ticket}` });
    const before = control;
    control = wire;
    made = Date.now();
    let heard = Date.now();
    const watch = setInterval(() => {
      if (Date.now() - heard > 15_000) wire.close();
    }, 1000);
    wire.each((message) => {
      heard = Date.now();
      const id = message.toString();
      if (id !== ".") void answer(welcome ?? to, id);
    });
    const closed = wire.onClose;
    wire.onClose = () => {
      closed();
      clearInterval(watch);
      if (control === wire && !stopped) {
        log("The relay hung up. Calling again.", true);
        wake();
      }
    };
    before?.close();
  }

  async function run() {
    let failures = 0;
    let known = false;
    while (!stopped) {
      try {
        welcome = await say();
        // A ticket lasts an hour. Long before that there is a new call with a new one, and no gap between the two.
        if (!control || control.closed || Date.now() - made > 1_800_000) {
          await call(welcome);
          await say();
          log(known ? "Back online." : "Online. Waiting for the server.");
          known = true;
        }
        failures = 0;
        await rest(every);
      } catch (error) {
        if (options.isOver(error)) throw error;
        if (!failures++) log("The server or the relay cannot be reached. Trying again.", true);
        await rest(Math.min(5000, 250 * 2 ** failures) * (0.5 + Math.random() / 2));
      }
    }
  }
  const done = run().finally(() => {
    stopped = true;
    control?.close();
  });
  return {
    /** Ends only when the server refuses it, or after `stop`. */
    done,
    connections: () => wires.size,
    async stop() {
      stopped = true;
      wake();
      // After the last sign of life, or that would bring it back.
      await Promise.race([done.catch(() => {}), new Promise((after) => setTimeout(after, 5000).unref())]);
      await say(true).catch(() => {});
      for (const wire of wires) wire.close();
    },
  };
}
