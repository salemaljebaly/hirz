import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { newKey } from "@hirz/crypto";
import { gatewayInstances, gateways as gatewayRows, notices } from "@hirz/db";
import { $ } from "bun";
import { eq } from "drizzle-orm";
import { watchGateways } from "../../apps/api/src/modules/gateways";
import { commandLine, until } from "../support/cli";
import { ask, customer } from "../support/customer";
import { scratch } from "../support/scratch";
import { join as invite, owner, refused, type TestServer, testServer } from "../support/server";

const { gateways, connections, dynamic } = contract;
type Boss = Awaited<ReturnType<typeof owner>>;
type Gateway = ReturnType<typeof startGateway>;

/** The program itself, in a network that this server may not enter. */
function startGateway(url: string, token: string, name: string, allow: string[]) {
  const child = commandLine(url).start(["gateway", "--name", name, ...allow.flatMap((rule) => ["--allow", rule])], {
    HIRZ_GATEWAY_TOKEN: token,
  });
  let said = "";
  void (async () => {
    for await (const piece of child.stderr) said += Buffer.from(piece);
  })();
  return {
    child,
    said: () => said,
    async end(signal: NodeJS.Signals = "SIGTERM") {
      child.kill(signal);
      return child.exited;
    },
  };
}
const online = (boss: Boss, id: string, count = 1) =>
  until(async () => {
    const { items } = await boss.call(gateways.list);
    const one = items.find((item) => item.id === id);
    return one?.instances.filter((instance) => instance.online).length === count && one;
  }, 20);

let shop: Awaited<ReturnType<typeof customer>>;
let server: TestServer;
let boss: Boss;
let made: { id: string; token: string };
let first: Gateway;
const place = () => `${shop.host === "localhost" ? "localhost" : shop.host}:${shop.port}`;
const connect = (name: string, gateway: string | null, more: object = {}) =>
  boss.call(connections.create, {
    body: { kind: "postgresql", name, gateway, settings: { ...shop.settings, ...more } },
  });
beforeAll(async () => {
  [server, shop] = await Promise.all([testServer(), customer()]);
  boss = await owner(server, "Boss");
  made = await boss.call(gateways.create, { body: { name: "Office" } });
  first = startGateway(server.url, made.token, "rack-1", [place()]);
  await online(boss, made.id);
}, 60_000);
afterAll(async () => {
  await first?.end();
  await server?.stop();
  await shop?.drop();
});

test("the gateway goes only where whoever runs it allows", async () => {
  const no = await refused(connect("Elsewhere", made.id, { port: new URL(server.url).port }));
  expect(no.message).toContain("does not allow");
  expect(first.said()).toContain("does not allow");
  expect((await refused(connect("Nowhere", crypto.randomUUID()))).code).toBe("not_found");
});

test("a database that nobody can reach from outside works through a gateway", async () => {
  expect((await refused(connect("Direct", null))).message).toContain("inside a private network");
  const connection = await connect("Office database", made.id);
  expect(connection).toMatchObject({ gateway: { id: made.id, name: "Office" }, failingSince: null });
  expect(connection.account).toContain("postgres");
  expect((await boss.call(connections.check, { connection: connection.id })).lastError).toBeNull();

  const { slug: project } = await boss.call(contract.projects.create, { body: { name: "Shop" } });
  const { id } = await boss.call(dynamic.create, {
    project,
    body: {
      name: "orders",
      kind: "postgresql",
      connection: connection.id,
      environment: "dev",
      settings: { schema: "public", rights: "read" },
    },
  });
  const { fields } = await boss.call(dynamic.lease, { project, dynamic: id, body: {} });
  const { username, password: secret } = fields as Record<string, { value: string }>;
  const as = { ...shop, database: shop.database, user: username!.value, password: secret!.value };
  expect(await ask(as, "select * from orders")).toEqual([{ id: 1 }]);

  const [item] = (await boss.call(gateways.list)).items;
  expect(item).toMatchObject({ name: "Office", online: true, uses: 1 });
  expect(item!.instances).toMatchObject([{ name: "rack-1", online: true }]);
  expect((await refused(boss.call(gateways.delete, { gateway: made.id }))).code).toBe("in_use");
});

test("requests over HTTPS go through it too, and the certificate is that of the service", async () => {
  const folder = scratch("hirz-tls");
  await $`openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=localhost -addext subjectAltName=DNS:localhost -keyout key.pem -out cert.pem`
    .cwd(folder)
    .quiet();
  const [key, cert] = ["key.pem", "cert.pem"].map((name) => readFileSync(join(folder, name), "utf8"));
  const heads: (string | null)[] = [];
  const service = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    tls: { key: key!, cert: cert! },
    async fetch(request) {
      heads.push(request.headers.get("host"));
      return Response.json({ access_token: (await request.formData()).get("grant_type") });
    },
  });
  const office = await boss.call(gateways.create, { body: { name: "Sign-in" } });
  const running = startGateway(server.url, office.token, "sso", [`localhost:${service.port}`]);
  await online(boss, office.id);
  const settings = { tokenUrl: `https://localhost:${service.port}/token`, clientId: "a", clientSecret: "b" };
  const make = (more: object) =>
    boss.call(connections.create, {
      body: { kind: "oauth2", name: "Sign-in server", gateway: office.id, settings: { ...settings, ...more } },
    });
  expect((await refused(make({}))).message).toContain("cannot be reached");
  expect(await make({ ca: cert })).toMatchObject({ account: "a" });
  expect(heads).toEqual([`localhost:${service.port}`]);
  await running.end();
  await service.stop(true);
}, 20_000);

test("when one gateway of two is killed the other takes over within ten seconds", async () => {
  const pool = await boss.call(gateways.create, { body: { name: "Pool" } });
  const two = [1, 2].map((n) => startGateway(server.url, pool.token, `pool-${n}`, [place()]));
  await online(boss, pool.id, 2);
  const connection = await connect("Pool database", pool.id);
  const works = async () => !(await boss.call(connections.check, { connection: connection.id })).lastError;
  for (let i = 0; i < 6; i++) expect(await works()).toBe(true);

  // Killed, and then the harder case: still there for the network, but it does not answer any more.
  await two[0]!.end("SIGKILL");
  let since = Date.now();
  for (let i = 0; i < 6; i++) expect(await works()).toBe(true);
  expect((Date.now() - since) / 6).toBeLessThan(10_000);

  const third = startGateway(server.url, pool.token, "pool-3", [place()]);
  await until(() => third.said().includes("Online."));
  two[1]!.child.kill("SIGSTOP");
  since = Date.now();
  for (let i = 0; i < 6; i++) {
    const started = Date.now();
    expect(await works()).toBe(true);
    expect(Date.now() - started).toBeLessThan(10_000);
  }
  two[1]!.child.kill("SIGCONT");
  await Promise.all([two[1]!.end(), third.end()]);
  // Whoever says goodbye is gone at once. Only the one that was killed is still remembered.
  const [left] = (await boss.call(gateways.list)).items.filter(({ id }) => id === pool.id);
  expect(left!.instances.map(({ name }) => name)).toEqual(["pool-1"]);
  const gone = await boss.call(connections.check, { connection: connection.id });
  expect(gone.lastError).toBe("The gateway Pool is offline.");
  // That the way is closed says nothing about the password.
  expect(gone.failingSince).toBeNull();
}, 60_000);

test("people hear once that a gateway is offline, and once that it is back", async () => {
  const { system } = server.services;
  const { id, token } = await boss.call(gateways.create, { body: { name: "Cellar" } });
  const heard = async () =>
    (await system.select({ kind: notices.kind, data: notices.data }).from(notices))
      .filter(({ data, kind }) => data.name === "Cellar" && kind.startsWith("gateway-"))
      .map(({ kind }) => kind);
  // One that never came has not gone.
  await watchGateways(server.services);
  expect(await heard()).toEqual([]);
  const cellar = startGateway(server.url, token, "cellar", [place()]);
  await online(boss, id);
  await cellar.end("SIGKILL");
  await watchGateways(server.services);
  expect(await heard()).toEqual([]);
  const ago = new Date(Date.now() - 90_000);
  await system.update(gatewayInstances).set({ seenAt: ago }).where(eq(gatewayInstances.gatewayId, id));
  await system.update(gatewayRows).set({ seenAt: ago }).where(eq(gatewayRows.id, id));
  await Promise.all([watchGateways(server.services), watchGateways(server.services)]);
  await watchGateways(server.services);
  expect(await heard()).toEqual(["gateway-offline"]);
  const [down] = (await boss.call(gateways.list)).items.filter((item) => item.id === id);
  expect(down).toMatchObject({ online: false, offlineSince: ago.toISOString() });

  const again = startGateway(server.url, token, "cellar", [place()]);
  await until(async () => (await heard()).length > 1);
  expect(await heard()).toEqual(["gateway-offline", "gateway-online"]);
  await again.end();
}, 30_000);

test("a new token cuts off what runs with the old one", async () => {
  const { id, token } = await boss.call(gateways.create, { body: { name: "Leaked" } });
  const old = startGateway(server.url, token, "old", [place()]);
  await online(boss, id);
  const connection = await connect("Leaked database", id);
  const next = await boss.call(gateways.newToken, { gateway: id });
  expect(next.token).not.toBe(token);
  expect((await boss.call(connections.check, { connection: connection.id })).lastError).toContain("is offline");
  const late = startGateway(server.url, token, "late", []);
  expect(await late.child.exited).not.toBe(0);
  expect(late.said()).toContain("not the token of a gateway");
  // The old one hears it at its next sign of life, within twenty seconds.
  expect(await old.child.exited).not.toBe(0);
}, 40_000);

test("only who manages gateways makes them, and nobody sees those of others", async () => {
  const member = await invite(server, boss, "Lina");
  expect((await refused(member.call(gateways.create, { body: { name: "Mine" } }))).code).toBe("not_allowed");
  const other = await owner(server, "Other");
  expect((await other.call(gateways.list)).items).toEqual([]);
  expect((await refused(other.call(gateways.delete, { gateway: made.id }))).code).toBe("not_found");
  const settings = { ...shop.settings };
  const theirs = other.call(connections.create, {
    body: { kind: "postgresql", name: "Theirs", gateway: made.id, settings },
  });
  expect((await refused(theirs)).code).toBe("not_found");
  expect((await refused(boss.call(gateways.create, { body: { name: "Office" } }))).code).toBe("already_exists");
  const bare = await boss.call(gateways.create, { body: { name: "Bare" } });
  expect((await boss.call(gateways.update, { gateway: bare.id, body: { name: "Bare metal" } })).name).toBe(
    "Bare metal",
  );
  await boss.call(gateways.delete, { gateway: bare.id });
  const wrong = { token: "hzg_wrong", name: "x", version: "0", publicKey: newKey().toString("base64") };
  expect((await refused(other.call(gateways.hello, { body: wrong }))).code).toBe("not_signed_in");
});

test("a relay of its own that is away for a minute is found again without help", async () => {
  const secret = newKey().toString("hex");
  const start = (port: number) => {
    const child = commandLine("http://localhost").start(["relay", "--port", String(port)], {
      HIRZ_RELAY_SECRET: secret,
    });
    const ready = until(async () => (await fetch(`http://127.0.0.1:${port}/health`).catch(() => null))?.ok);
    return { child, ready };
  };
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = probe.port!;
  await probe.stop(true);
  let relay = start(port);
  await relay.ready;
  const other = await testServer({ HIRZ_RELAY_URL: `http://127.0.0.1:${port}`, HIRZ_RELAY_SECRET: secret });
  const chief = await owner(other, "Chief");
  const { id, token } = await chief.call(gateways.create, { body: { name: "Far" } });
  const far = startGateway(other.url, token, "far", [place()]);
  await online(chief, id);
  const connection = await chief.call(connections.create, {
    body: { kind: "postgresql", name: "Far database", gateway: id, settings: shop.settings },
  });
  const check = async () => (await chief.call(connections.check, { connection: connection.id })).lastError;
  expect(await check()).toBeNull();
  relay.child.kill("SIGKILL");
  await relay.child.exited;
  expect(await check()).toBe("The gateway Far is offline.");
  await Bun.sleep(Number(Bun.env.RELAY_AWAY ?? 60) * 1000);
  relay = start(port);
  await relay.ready;
  const since = Date.now();
  await until(async () => (await check()) === null, 15);
  expect(Date.now() - since).toBeLessThan(10_000);
  expect(far.said()).toContain("Back online.");
  // Nothing of the server went to the relay in a form that it could use.
  await far.end();
  relay.child.kill();
  await other.stop();
}, 120_000);
