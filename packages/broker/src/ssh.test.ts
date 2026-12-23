import { expect, test } from "bun:test";
import { connect, createServer, type Server as Line, type Socket } from "node:net";
import { Client, Server, utils } from "ssh2";
import { newHostKey, runAt, signIn, ssh } from "./ssh";

const listening = (line: Line) =>
  new Promise<number>((done) => line.listen(0, "127.0.0.1", () => done((line.address() as { port: number }).port)));

/** A server whose words arrive in one piece, as those of a quick command do on a busy line. */
async function quickServer() {
  const key = newHostKey();
  const server = new Server({ hostKeys: [key] }, (client) => {
    client.on("error", () => undefined);
    client.on("authentication", (context) => context.accept());
    client.on("ready", () =>
      client.on("session", (accept) =>
        accept().on("exec", (accept) => {
          const channel = accept();
          channel.write("said");
          channel.exit(7);
          channel.end();
        }),
      ),
    );
  });
  const port = await listening(server as unknown as Line);
  const line = createServer((near) => {
    const far = connect(port, "127.0.0.1");
    near.pipe(far);
    let waiting: Buffer[] = [];
    far.on("data", (part) => {
      if (!waiting.length)
        setTimeout(() => {
          near.write(Buffer.concat(waiting));
          waiting = [];
        }, 20);
      waiting.push(part as Buffer);
    });
    for (const [one, other] of [
      [near, far],
      [far, near],
    ] as [Socket, Socket][])
      one.on("error", () => other.destroy()).on("close", () => other.destroy());
  });
  const parsed = utils.parseKey(key);
  if (parsed instanceof Error) throw parsed;
  const far = {
    ...{ host: "127.0.0.1", port: await listening(line), tls: false, ca: null, trust: false, database: "" },
    ...{ username: "deploy", password: "x", privateKey: null },
    hostKey: `ssh-ed25519 ${parsed.getPublicSSH().toString("base64")}`,
  };
  return { far, stop: () => [line, server].map((one) => one.close()) };
}
const way = { options: {}, address: async (to: { host: string; port: number }) => to } as never;

test("a command that ends at once still says how it ended", async () => {
  const { far, stop } = await quickServer();
  const client = await signIn(way, far);
  for (let n = 0; n < 5; n++)
    expect(await runAt(client, "quick", 100, () => undefined)).toEqual({ output: "said", code: 7, more: false });
  client.end();

  // The same through the program of somebody.
  const written: string[] = [];
  const track = async () => (kind: string, data: unknown) => void written.push(`${kind} ${data}`);
  const service = { socket: far, hide: [] };
  const door = createServer((near) => {
    void ssh(way, { hold: () => () => undefined }, service, near, newHostKey(), async () => {}, track as never);
  });
  const port = await listening(door);
  const program = new Client();
  await new Promise((done, fail) => {
    program.once("ready", () => done(undefined)).once("error", fail);
    program.connect({ host: "127.0.0.1", port, username: "me" });
  });
  expect(await runAt(program, "quick", 100, () => undefined)).toMatchObject({ code: 7 });
  expect(written).toContain("answer 7");
  program.end();
  door.close();
  stop();
});
