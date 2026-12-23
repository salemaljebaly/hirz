import { createServer } from "node:net";
import { SocketStream } from "./socket-stream";

export type SessionHello = {
  title: string;
  token?: string;
  certificate?: string;
  width?: number;
  height?: number;
};
type Goal = {
  /** The address of the server. */
  url: string;
  token: string;
  way: "program" | "terminal" | "statements" | "screen";
  size?: { columns: number; rows: number } | { width: number; height: number };
  /** The certificate of an authority of one's own that the server has its own from. */
  ca?: string | undefined;
};
/** A picture is where it belongs, as four numbers of two bytes, and then a PNG. */
type Said = { ready?: true; end?: string; took?: number; picture?: Uint8Array } & Partial<SessionHello> &
  Record<string, unknown>;

/** One connection of a session that was started before. Whatever comes is what the other side says. */
export async function joinSession({ url, token, way, size, ca }: Goal) {
  const to = new URL("/v1/session-stream", url.replace(/\/*$/, "/"));
  to.protocol = to.protocol === "https:" ? "wss:" : "ws:";
  to.search = new URLSearchParams({
    way,
    ...(size && Object.fromEntries(Object.entries(size).map(([name, value]) => [name, String(value)]))),
  }).toString();
  const socket = new WebSocket(to, {
    protocols: ["hirz", token],
    ...(ca && { tls: { ca } }),
  } as never);
  socket.binaryType = "arraybuffer";
  const lost = "The connection was lost.";
  let why = lost;
  const close = () => {
    if (why === lost) why = "";
    socket.close(1000);
  };
  const stream = new SocketStream({ send: (data) => socket.send(data), close });
  const hearing = new Set<(said: Said) => void>();
  const over = new Promise<string>((done) => {
    socket.onclose = ({ code }) => {
      if (code === 1000 && why === lost) why = "";
      done(why);
      stream.over();
    };
  });
  const hello = await new Promise<SessionHello>((done, fail) => {
    socket.onerror = () => fail(new Error(`${to.host} cannot be reached.`));
    void over.then((reason) => fail(new Error(reason || "This session has ended.")));
    socket.onmessage = ({ data }) => {
      if (typeof data !== "string" && way !== "screen") return stream.arrive(new Uint8Array(data as ArrayBuffer));
      const said: Said = typeof data === "string" ? JSON.parse(data) : { picture: new Uint8Array(data as ArrayBuffer) };
      if (said.took) stream.took(said.took);
      else if (said.end) why = said.end;
      else if (said.ready) done(said as SessionHello);
      for (const hear of hearing) hear(said);
    };
  });
  return {
    ...{ hello, stream, over },
    say: (what: object) => socket.send(JSON.stringify(what)),
    hear: (listener: (said: Said) => void) => void hearing.add(listener),
    close,
  };
}

/**
 * A port on this machine that leads through a session to its account. Every
 * connection is one of the session, so programs may open as many as they like.
 */
export async function sessionDoor(goal: Omit<Goal, "way">, told: (problem: string) => void, port = 0) {
  const server = createServer({ pauseOnConnect: true }, async (near) => {
    near.on("error", () => near.destroy());
    try {
      const { stream, over } = await joinSession({ ...goal, way: "program" });
      stream.on("error", () => near.destroy());
      void over.then((why) => {
        if (why) told(why);
      });
      near.pipe(stream).pipe(near);
      near.once("close", () => stream.destroy());
      near.resume();
    } catch (error) {
      told((error as Error).message);
      near.destroy();
    }
  });
  await new Promise<void>((done, fail) => server.once("error", fail).listen(port, "127.0.0.1", done));
  return { port: (server.address() as { port: number }).port, close: () => void server.close() };
}
