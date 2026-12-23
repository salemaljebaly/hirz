import type { Duplex } from "node:stream";
import type { OpenService } from "@hirz/contracts";
import {
  type AuthContext,
  type Channel,
  Client,
  type PseudoTtyOptions,
  Server,
  type ServerChannel,
  type Session,
} from "ssh2";
import { covering } from "./cover";
import type { Live, Work } from "./proxy";
import { type Far, reach } from "./wire";

/** The connection to the real server, which has to prove itself with the one key that is written down here. */
async function signIn(proxy: Work, to: Far): Promise<Client> {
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
  live: Live,
  service: OpenService,
  near: Duplex,
  hostKey: string,
  may: (what: string) => Promise<void>,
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
      session.on("pty", (accept, _, info) => {
        terminal = info as unknown as PseudoTtyOptions;
        accept?.();
      });
      session.on("window-change", (accept, _, { rows, cols, height, width }) => {
        open?.setWindow(rows, cols, height, width);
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
          await may(what);
          const client = await ready;
          const theirs = await new Promise<Channel>((done, fail) =>
            begin(client, (error, channel) => (error ? fail(error) : done(channel))),
          );
          open = theirs;
          mine.on("error", () => theirs.close());
          theirs.on("error", () => mine.close());
          mine.pipe(theirs);
          theirs.pipe(covering(service.hide)).pipe(mine, { end: false });
          theirs.stderr.pipe(covering(service.hide)).pipe(mine.stderr, { end: false });
          let ended: (() => void) | undefined;
          theirs.on("exit", (code: number | null, signal?: string, dumped?: boolean, text?: string) => {
            ended = () => (code === null ? mine.exit(signal ?? "TERM", dumped, text) : mine.exit(code));
          });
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
