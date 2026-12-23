import { type Duplex, PassThrough } from "node:stream";
import type { OpenService } from "@hirz/contracts";
import {
  type AuthContext,
  type Channel,
  Client,
  type ClientChannel,
  type PseudoTtyOptions,
  Server,
  type ServerChannel,
  type Session,
  utils,
} from "ssh2";
import { covering } from "./cover";
import type { Live, Work } from "./proxy";
import { type Track, witness } from "./watch";
import { type Far, reach } from "./wire";

/** The connection to the real server, which has to prove itself with the one key that is written down here. */
export async function signIn(proxy: Pick<Work, "address">, to: Far): Promise<Client> {
  const sock = await reach(proxy, to);
  const [, wanted = ""] = (to.hostKey ?? "").split(" ");
  const client = new Client();
  await new Promise<void>((done, fail) => {
    client.once("ready", done);
    client.once("error", (error) => {
      sock.destroy();
      fail(new Error(`${to.host}: ${error.message}`));
    });
    client.connect({
      sock,
      username: to.username,
      ...(to.password !== null && { password: to.password }),
      ...(to.privateKey !== null && { privateKey: to.privateKey }),
      hostVerifier: (theirs: Buffer) => theirs.toString("base64") === wanted,
      readyTimeout: 15_000,
      keepaliveInterval: 20_000,
    });
  });
  client.on("error", () => client.end());
  return client;
}

/**
 * Plays the server to the agent and passes on what it runs there. Only
 * commands, terminals and files pass: a tunnel through the server would lead
 * to places that nobody has allowed.
 */
export async function ssh(
  proxy: Work,
  live: Pick<Live, "hold">,
  service: { socket: Far | null } & Pick<OpenService, "hide">,
  near: Duplex,
  hostKey: string,
  may: (what: string) => Promise<void>,
  /** Writes down what one command or terminal says and hears. */
  track?: () => Promise<Track>,
) {
  const to = service.socket!;
  const server = new Server({ hostKeys: [hostKey] });
  await new Promise<void>((over) => {
    let far: Client | undefined;
    const free = live.hold(() => near.destroy());
    near.once("close", () => {
      free();
      far?.end();
      over();
    });
    server.once("connection", (connection) => {
      connection.on("error", () => near.destroy());
      // Whoever has come this far through the tunnel has proved who they are.
      connection.on("authentication", (context: AuthContext) => context.accept());
      connection.on("ready", () => {
        const ready = signIn(proxy, to);
        ready.then(
          (client) => {
            far = client;
            client.once("close", () => near.destroy());
          },
          () => {},
        );
        connection.on("session", (accept) => serve(accept(), ready));
      });
    });
    const serve = (session: Session, ready: Promise<Client>) => {
      let terminal: PseudoTtyOptions | undefined;
      let open: Channel | undefined;
      let note: Track | undefined;
      const size = (columns: number, rows: number) => note?.("size", `${columns}x${rows}`);
      session.on("pty", (accept, _, info) => {
        terminal = info as unknown as PseudoTtyOptions;
        accept?.();
      });
      session.on("window-change", (accept, _, { rows, cols, height, width }) => {
        open?.setWindow(rows, cols, height, width);
        size(cols, rows);
        accept?.();
      });
      session.on("signal", (accept, _, { name }) => {
        open?.signal(name);
        accept?.();
      });
      const run = async (
        what: string,
        accept: () => ServerChannel,
        begin: (client: Client, done: (error: Error | undefined, channel: Channel) => void) => void,
      ) => {
        const mine = accept();
        try {
          note = await track?.();
          if (terminal) size(terminal.cols ?? 80, terminal.rows ?? 24);
          note?.("command", what);
          await may(what).catch((error) => {
            note?.("refused", error.message);
            throw error;
          });
          const client = await ready;
          let ended: (() => void) | undefined;
          const theirs = await new Promise<Channel>((done, fail) =>
            begin(client, (error, channel) => {
              if (error) return fail(error);
              // At once: a short command may have ended in the same packet that says it began.
              channel.on("exit", (code: number | null, signal?: string, dumped?: boolean, text?: string) => {
                note?.("answer", code === null ? (signal ?? "TERM") : String(code));
                ended = () => (code === null ? mine.exit(signal ?? "TERM", dumped, text) : mine.exit(code));
              });
              done(channel);
            }),
          );
          open = theirs;
          mine.on("error", () => theirs.close());
          theirs.on("error", () => mine.close());
          const seen = (kind: "in" | "out" | "error") => (note ? witness(note, kind) : new PassThrough());
          mine.pipe(seen("in")).pipe(theirs);
          theirs.pipe(covering(service.hide)).pipe(seen("out")).pipe(mine, { end: false });
          theirs.stderr.pipe(covering(service.hide)).pipe(seen("error")).pipe(mine.stderr, { end: false });
          theirs.on("close", () =>
            // Everything it said has to get out before the end does.
            setTimeout(() => {
              ended?.();
              mine.end();
            }, 50),
          );
        } catch (error) {
          mine.stderr.write(`${(error as Error).message}\n`);
          mine.exit(1);
          mine.end();
        }
      };
      session.on("exec", (accept, _, { command }) =>
        run(command, accept, (client, done) => client.exec(command, terminal ? { pty: terminal } : {}, done)),
      );
      session.on("shell", (accept) => run("A shell", accept, (client, done) => client.shell(terminal ?? false, done)));
      session.on("subsystem", (accept, reject, { name }) => {
        if (name !== "sftp") return reject?.();
        run("Files (sftp)", accept as () => ServerChannel, (client, done) =>
          (client as Client & { subsys(name: string, done: unknown): void }).subsys("sftp", done),
        );
      });
    };
    // It takes any stream for a connection that has just come in.
    server.injectSocket(near as never);
  });
}

/** What a server of ours says it is. */
export const newHostKey = () => utils.generateKeyPairSync("ed25519").private;
export type Size = { columns: number; rows: number };
/** A shell with a terminal of this size. */
export const shellAt = (client: Client, { columns, rows }: Size) =>
  new Promise<ClientChannel>((done, fail) =>
    client.shell({ term: "xterm-256color", cols: columns, rows }, (error, channel) =>
      error ? fail(error) : done(channel),
    ),
  );
/** Runs one command, and waits for its end. `most` is how many bytes of its words are kept. */
export function runAt(client: Client, command: string, most: number, hear: (part: Buffer) => unknown) {
  const parts: Buffer[] = [];
  let size = 0;
  let code: number | null = null;
  const listen = (part: Buffer) => {
    hear(part);
    if (size < most) parts.push(part.subarray(0, most - size));
    size += part.length;
  };
  return new Promise<{ output: string; code: number | null; more: boolean }>((done, fail) =>
    client.exec(command, (error, channel) => {
      if (error) return fail(error);
      // At once: a short command may have ended in the same packet that says it began.
      channel.on("exit", (ended: number | null) => {
        code = ended;
      });
      channel.on("data", listen);
      channel.stderr.on("data", listen);
      channel.once("close", () => done({ output: Buffer.concat(parts).toString(), code, more: size > most }));
      // Nobody types here, so a program that waits for somebody ends.
      channel.end();
    }),
  );
}
