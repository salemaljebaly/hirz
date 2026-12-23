import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { connect, createServer, type Server, type Socket } from "node:net";
import { evilRelay } from "../../../tests/support/evil-relay";
import { ask, door, makeRelay, newKeyPair, newTicket, type RelayData, readRule, startGateway, type Way } from ".";
import { Handshake } from "./noise";
import { allowed } from "./rules";

const secret = randomBytes(32).toString("hex");
const [server, stranger] = [newKeyPair(), newKeyPair()];
const listening = async (serve: (socket: Socket) => void) => {
  const target = createServer({ allowHalfOpen: true }, serve);
  await new Promise<void>((done) => target.listen(0, "127.0.0.1", done));
  return { target, port: (target.address() as { port: number }).port };
};
/** A gateway of this process at a relay, and the way to it. */
async function gatewayAt(relay: string, rules = ["127.0.0.0/8"]) {
  let publicKey = "";
  let online = false;
  const lines: string[] = [];
  const running = startGateway({
    rules: rules.map(readRule),
    log: (text) => lines.push(text),
    isOver: () => false,
    every: 0.2,
    hello: async (hello) => {
      publicKey = hello.publicKey;
      online = hello.connected;
      return {
        instance: "one",
        relay,
        ticket: newTicket(secret, "serve", "one", 60),
        serverKey: server.publicKey.toString("base64"),
      };
    },
  });
  const ways = async (): Promise<Way[]> => [
    { relay, ticket: newTicket(secret, "ask", "one", 60), publicKey: Buffer.from(publicKey, "base64") },
  ];
  while (!online) await Bun.sleep(10);
  return { ...running, ways, lines };
}
const serveRelay = (port = 0) => {
  const relay = makeRelay(secret);
  const web = Bun.serve<RelayData>({
    port,
    fetch: (request, self) => relay.take(request, self) || undefined,
    websocket: relay.websocket,
  });
  return {
    url: `http://127.0.0.1:${web.port}`,
    port: web.port!,
    async stop() {
      relay.stop();
      await web.stop(true);
    },
  };
};
/** Says something there, closes its half, and gives back all that it hears. */
const say = (port: number, text: string | Buffer, host = "127.0.0.1") =>
  new Promise<Buffer>((done, fail) => {
    const heard: Buffer[] = [];
    const socket = connect({ host, port, allowHalfOpen: true }, () => socket.end(text));
    socket.on("data", (data: Buffer) => heard.push(data));
    socket.on("end", () => done(Buffer.concat(heard)));
    socket.on("error", fail);
    socket.on("close", () => fail(new Error("It hung up.")));
  });

let echo: { target: Server; port: number };
let calls = 0;
beforeAll(async () => {
  echo = await listening((socket) => {
    calls++;
    const heard: Buffer[] = [];
    socket.on("data", (data: Buffer) => heard.push(data));
    socket.on("error", () => {});
    socket.on("end", () => socket.end(Buffer.concat([Buffer.from("heard "), ...heard])));
  });
});
afterAll(() => void echo.target.close());

test("bytes go both ways unchanged, also many of them, and each half closes on its own", async () => {
  const relay = serveRelay();
  const gateway = await gatewayAt(relay.url);
  const at = await door(gateway.ways, server, { host: "127.0.0.1", port: echo.port });
  expect((await say(at.port, "hello")).toString()).toBe("heard hello");
  const much = randomBytes(40 * 1024 * 1024);
  const before = process.memoryUsage().rss;
  const back = await say(at.port, much);
  const sum = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
  expect(back.length).toBe(much.length + 6);
  expect(sum(back.subarray(6))).toBe(sum(much));
  expect(process.memoryUsage().rss - before).toBeLessThan(600e6);
  const many = await Promise.all(Array.from({ length: 50 }, (_, i) => say(at.port, `n${i}`)));
  expect(many.map(String)).toEqual(Array.from({ length: 50 }, (_, i) => `heard n${i}`));
  expect(gateway.connections()).toBe(0);
  await gateway.stop();
  await relay.stop();
}, 30_000);

test("somebody who reads slowly does not fill the memory of those in between", async () => {
  const relay = serveRelay();
  const gateway = await gatewayAt(relay.url);
  let written = 0;
  const { target, port } = await listening((socket) => {
    socket.on("error", () => {});
    const more = () => {
      while (written < 200e6) {
        written += 65_536;
        if (!socket.write(Buffer.alloc(65_536))) return void socket.once("drain", more);
      }
      socket.end();
    };
    more();
  });
  const at = await door(gateway.ways, server, { host: "127.0.0.1", port });
  const socket = connect(at.port, "127.0.0.1");
  socket.pause();
  await Bun.sleep(1000);
  expect(written).toBeLessThan(30e6);
  socket.destroy();
  target.close();
  await gateway.stop();
  await relay.stop();
});

test("a quiet connection stays", async () => {
  const relay = serveRelay();
  const gateway = await gatewayAt(relay.url);
  const { target, port } = await listening((socket) => {
    socket.on("data", (data) => socket.write(data));
  });
  const at = await door(gateway.ways, server, { host: "127.0.0.1", port });
  const socket = connect(at.port, "127.0.0.1");
  await Bun.sleep(12_000);
  const heard = new Promise((done) => socket.once("data", (data) => done(String(data))));
  socket.write("still here");
  expect(await heard).toBe("still here");
  socket.destroy();
  target.close();
  await gateway.stop();
  await relay.stop();
}, 20_000);

test("a relay in the hands of an attacker sees nothing and can do nothing", async () => {
  const relay = evilRelay();
  const gateway = await gatewayAt(relay.url);
  const goal = { host: "127.0.0.1", port: echo.port };
  const plain = "canary-password-4711";
  const at = await door(gateway.ways, server, goal);
  expect((await say(at.port, plain)).toString()).toBe(`heard ${plain}`);
  const everything = Buffer.concat([...relay.seen.map(({ message }) => message), Buffer.from(relay.heads.join())]);
  for (const text of [plain, '127.0.0.1"', `${echo.port}`, "heard"])
    for (const encoding of ["utf8", "base64", "hex"] as const)
      expect(everything.includes(encoding === "utf8" ? text : Buffer.from(text).toString(encoding))).toBe(false);

  // What a server once said, said again.
  const said = relay.seen.filter(({ side }) => side === "ask").map(({ message }) => message);
  const before = calls;
  const again = await relay.call();
  for (const message of said) again.send(message);
  await Bun.sleep(300);
  expect(again.heard).toHaveLength(1);
  expect(again.closed()).toBe(true);

  // Its own keys instead of those of the server, and no keys at all.
  const { publicKey } = (await gateway.ways())[0]!;
  const own = await relay.call();
  own.send(new Handshake(true, stranger, publicKey).write());
  await Bun.sleep(300);
  expect(own.heard).toHaveLength(0);
  expect(own.closed()).toBe(true);
  const rough = await relay.call();
  rough.send(Buffer.from(JSON.stringify(goal)));
  await Bun.sleep(300);
  expect([rough.heard.length, rough.closed()]).toEqual([0, true]);

  // Every message of a real connection changed, doubled, held back, swapped for its own, or sent back.
  const twists: Record<string, typeof relay.twist> = {
    changed: ({ message }) => {
      const other = Buffer.from(message);
      other[other.length - 1]! ^= 1;
      return [other];
    },
    doubled: ({ message }) => [message, message],
    "cut short": ({ message }) => [message.subarray(0, message.length - 1)],
    empty: () => [Buffer.alloc(0)],
    random: ({ message }) => [randomBytes(message.length)],
  };
  for (const [name, twist] of Object.entries(twists)) {
    relay.twist = twist;
    expect([
      name,
      await ask(await gateway.ways(), server, goal).then(
        () => "open",
        (error) => error.code,
      ),
    ]).toEqual([name, "away"]);
  }
  relay.twist = ({ message }) => [message];
  expect(calls).toBe(before);

  // In the middle of an open connection.
  const line = await door(gateway.ways, server, goal);
  relay.twist = ({ side, message }) => (side === "ask" ? [message, message] : [message]);
  await expect(say(line.port, "drop table")).rejects.toThrow();
  relay.twist = ({ message }) => [message];

  // It pretends to be the gateway.
  const fake: Way = { ...(await gateway.ways())[0]!, publicKey: stranger.publicKey };
  await expect(ask([fake], server, goal)).rejects.toThrow("does not answer");
  expect((await say((await door(gateway.ways, server, goal)).port, "fine")).toString()).toBe("heard fine");
  await gateway.stop();
  await relay.stop();
}, 60_000);

test("a relay lets nobody through without a ticket", async () => {
  const relay = serveRelay();
  const gateway = await gatewayAt(relay.url);
  const [way] = await gateway.ways();
  const goal = { host: "127.0.0.1", port: echo.port };
  for (const ticket of [
    "",
    "x.y",
    newTicket("another secret", "ask", "one", 60),
    newTicket(secret, "serve", "one", 60),
    newTicket(secret, "ask", "one", -1),
    newTicket(secret, "ask", "two", 60),
  ])
    await expect(ask([{ ...way!, ticket }], server, goal)).rejects.toThrow("does not answer");
  await gateway.stop();
  await expect(ask([way!], server, goal)).rejects.toThrow("does not answer");
  await relay.stop();
});

test("whoever runs the gateway says where it may go", async () => {
  const may = (rules: string[], host: string, port = 5432) =>
    allowed(rules.map(readRule), { host, port }).then(
      () => true,
      (error) => {
        if (error.code !== "refused") throw error;
        return false;
      },
    );
  expect(await may([], "10.1.2.3")).toBe(true);
  for (const host of [
    "127.0.0.1",
    "169.254.169.254",
    "::1",
    "::ffff:169.254.169.254",
    "localhost",
    "0.0.0.0",
    "fd00:ec2::254",
  ])
    expect([host, await may([], host)]).toEqual([host, false]);
  expect(await may(["10.0.0.0/8:5432"], "10.1.2.3")).toBe(true);
  expect(await may(["10.0.0.0/8:5432"], "10.1.2.3", 22)).toBe(false);
  expect(await may(["10.0.0.0/8:5432"], "11.1.2.3")).toBe(false);
  expect(await may(["localhost:5432"], "LocalHost")).toBe(true);
  expect(await may(["localhost:5432"], "127.0.0.1")).toBe(false);
  expect(await may(["[fd00::/8]:5432"], "fd12::1")).toBe(true);
  expect(await may(["fd00::/8"], "fd12::1", 1)).toBe(true);
  const { name } = readRule("*.internal:5432");
  expect(["db.internal", "a.b.internal", "internal", "db.internal.evil.com"].map((host) => name!.test(host))).toEqual([
    true,
    true,
    false,
    false,
  ]);
  for (const wrong of ["", "db:99999", ":5432"]) expect(() => readRule(wrong)).toThrow("is not a rule");
});
