import { expect, test } from "bun:test";
import { createSecureContext, createServer, type TLSSocket } from "node:tls";
import { contract } from "@hirz/contracts";
import { certificateDeliveries as rows } from "@hirz/db";
import { eq, sql } from "drizzle-orm";
import { work } from "../../apps/api/src/jobs";
import { dueDeliveries, runDelivery } from "../../apps/api/src/modules/certificates/deliveries/engine";
import { start } from "../../apps/api/src/services";
import { until } from "../support/cli";
import { deliveryBench, print, refused } from "../support/deliveries";
import { join } from "../support/server";
import { type Pair, type PlaceStand, paloAlto, placeStands } from "../support/services/places";

const { audit, certificateDeliveries: deliveries, certificates, connections, events, notices, projects } = contract;
const all = deliveryBench();
const { issue, pairOf, printOf, renew, run } = all;
/** One certificate that is on its way to one place. */
async function sent(stand: PlaceStand, more: object = {}) {
  const { bench, at } = all;
  bench.road.use(stand);
  const [certificate, connection] = [await issue(), (await bench.connect(stand)).id];
  const body = { kind: stand.kind, connection, settings: stand.settings, replace: true, ...more };
  const made = await bench.boss.call(deliveries.create, { ...at, certificate, body });
  return { certificate, connection, id: made.id, made };
}
const happened = async (id: string) =>
  (await all.bench.boss.call(events.list, { ...all.at, query: { limit: 200 } })).items
    .filter(({ data }) => (data as { id?: string }).id === id)
    .map(({ kind }) => kind);
const told = async (name: string) =>
  (await all.bench.boss.call(notices.list, { query: { limit: 50 } })).items.filter(
    ({ kind, data }) => kind === "delivery-failed" && data.name === name,
  );
const get = async (id: string) =>
  (await all.bench.boss.call(deliveries.list, { ...all.at, query: {} })).items.find((one) => one.id === id)!;

test("the old one stays until the address really shows the new one", async () => {
  const stand = await placeStands["f5-big-ip"]();
  // The program in front takes what is served only when somebody lets it.
  let shows: Pair | undefined;
  const front = createServer({
    SNICallback: (_, done) =>
      done(null, createSecureContext({ cert: shows!.certificate + shows!.chain, key: shows!.key })),
  });
  front.on("tlsClientError", () => undefined);
  front.on("secureConnection", (socket: TLSSocket) => socket.on("error", () => undefined).end());
  await new Promise<void>((done) => front.listen(0, "127.0.0.1", done));
  all.ends.push(() => front.close());
  const address = `127.0.0.1:${(front.address() as { port: number }).port}`;

  const { id, certificate } = await sent(stand, { address });
  shows = await pairOf(certificate);
  expect(await run(id, stand)).toMatchObject({ state: "there", version: 1 });
  const first = await printOf(certificate);
  await renew(certificate);
  let shown = await run(id, stand, undefined, 1);
  expect(shown).toMatchObject({ state: "trying", version: 2, leftovers: 1 });
  expect(shown.problem).toContain(`${address} still shows another certificate`);
  expect(stand.held()).toHaveLength(2);
  expect((stand.held() as string[]).map(print)).toContain(first);
  front.close();
  shown = await run(id, stand, undefined, 1);
  expect(shown.problem).toContain(`Nobody answers at ${address}`);
  await new Promise<void>((done) => front.listen(Number(address.split(":")[1]), "127.0.0.1", done));
  shows = await pairOf(certificate);
  shown = await run(id, stand, undefined, 1);
  expect(shown).toMatchObject({ state: "there", version: 2, leftovers: 0, problem: null });
  expect((stand.held() as string[]).map(print)).toEqual([await printOf(certificate)]);
});

test("an old one that cannot be taken away is no failure, and goes later", async () => {
  const stand = await placeStands["f5-big-ip"]();
  const { id, certificate } = await sent(stand);
  await run(id, stand);
  await renew(certificate);
  // Somebody has put the old one into another profile as well.
  const { "bigip.example.com": route } = stand.routes;
  let isUsed = true;
  all.bench.road.routes["bigip.example.com"] = async (request) =>
    isUsed && request.method === "DELETE"
      ? Response.json({ code: 400, message: "01070712:3: file is in use by a profile" }, { status: 400 })
      : route!(request);
  let shown = await run(id, stand);
  expect(shown).toMatchObject({ state: "there", version: 2, leftovers: 1, problem: null });
  expect(shown.nextTryAt).not.toBeNull();
  expect(await happened(id)).toEqual(["certificate.delivered", "certificate.delivered"]);
  isUsed = false;
  shown = await run(id, stand);
  expect(shown).toMatchObject({ state: "there", leftovers: 0, nextTryAt: null });
  expect(stand.held()).toHaveLength(1);
});

test("a revoked certificate is not sent any more, and what is there stays until a new one comes", async () => {
  const { bench, at } = all;
  const stand = placeStands["azure-key-vault"]();
  const { id, certificate } = await sent(stand);
  await run(id, stand);
  await bench.boss.call(certificates.revoke, { ...at, certificate, body: { reason: "superseded" } });
  const shown = await run(id, stand);
  expect(shown).toMatchObject({ state: "stuck", nextTryAt: null });
  expect(shown.problem).toContain("was revoked");
  expect(print(await stand.served())).toBeDefined();
  // Whoever revoked it knows, so nobody is told.
  expect(await happened(id)).toEqual(["certificate.delivered"]);
  const body = { kind: stand.kind, connection: shown.connection.id, settings: { ...stand.settings, name: "two" } };
  expect(await refused(bench.boss.call(deliveries.create, { ...at, certificate, body }))).toBe("conflict");
});

test("people hear once that it does not arrive, and once more when it does", async () => {
  const { bench } = all;
  const { road, server } = bench;
  const stand = placeStands["nutanix-prism-central"]();
  const { id, made } = await sent(stand);
  const { name } = made.certificate;
  road.trouble = "down";
  for (let i = 0; i < 6; i++) await run(id, stand);
  let shown = await get(id);
  expect(shown).toMatchObject({ state: "trying", version: null });
  expect(await happened(id)).toEqual(["delivery.failed"]);
  const [notice, ...more] = await told(name);
  expect(more).toHaveLength(0);
  expect(notice!.page).toContain(`certificate=${made.certificate.id}`);
  road.trouble = "limited";
  shown = await run(id, stand);
  // It says when to come again, and that is what happens.
  const [row] = await server.services.system.select().from(rows).where(eq(rows.id, id));
  expect(row!.nextTryAt!.getTime() - Date.now()).toBeGreaterThan(70_000);
  expect(row!.nextTryAt!.getTime() - Date.now()).toBeLessThan(80_000);
  road.trouble = "none";
  shown = await run(id, stand);
  expect(shown).toMatchObject({ state: "there", problem: null });
  expect(await happened(id)).toEqual(["delivery.failed", "certificate.delivered", "delivery.recovered"]);
  expect(await told(name)).toHaveLength(1);
});

test("a credential that is not accepted any more is told at the connection as well", async () => {
  const { bench } = all;
  const stand = placeStands.imperva();
  const { id, connection } = await sent(stand);
  bench.road.routes["my.imperva.com"] = () => Response.json({ res: 9411, res_message: "Authentication invalid" });
  const shown = await run(id, stand);
  expect(shown.state).toBe("stuck");
  expect(shown.problem).not.toContain("imperva-key");
  const jobs = await bench.server.services.system.execute(
    sql`select data from jobs.job where name = 'connections.check' and data->>'id' = ${connection}`,
  );
  expect(jobs.rows.length).toBeGreaterThan(0);
});

test("the worker brings a renewal by itself, and takes over what was given up in the middle", async () => {
  const { bench, at } = all;
  const { services } = bench.server;
  const stand = placeStands["kemp-loadmaster"]();
  const { id, certificate } = await sent(stand);
  const worker = await start(bench.server.config, { worker: true, mail: async () => {}, send: bench.road.send });
  await work(worker);
  try {
    await until(async () => (await get(id)).state === "there", 20_000);
    await renew(certificate);
    await until(async () => (await get(id)).version === 2, 20_000);
    expect((stand.held() as string[]).map(print)).toEqual([await printOf(certificate)]);

    // A worker that died in the middle has left it as running.
    await services.system
      .update(rows)
      .set({ state: "running", busyUntil: sql`now() - interval '1 second'`, checkedAt: null })
      .where(eq(rows.id, id));
    await dueDeliveries(services);
    await until(async () => (await get(id)).state === "there", 20_000);

    // Nothing is asked of the place while nothing is due.
    bench.road.writes = [];
    await dueDeliveries(services);
    await Bun.sleep(500);
    expect(bench.road.writes).toHaveLength(0);
    // And one look now and then finds what others have changed there.
    await stand.intrude(await pairOf(await issue(40)));
    await services.system.update(rows).set({ checkedAt: sql`now() - interval '7 hours'` }).where(eq(rows.id, id));
    await dueDeliveries(services);
    await until(async () => (await get(id)).state === "stuck", 20_000);
    expect((await bench.boss.call(certificates.get, { ...at, certificate })).version).toBe(2);
  } finally {
    // The other tests are workers themselves.
    await worker.stop();
  }
}, 90_000);

test("a renewal that comes while the last one is on its way goes out right after it", async () => {
  const stand = placeStands["gcp-certificate-manager"]();
  const { id, certificate } = await sent(stand);
  const { "certificatemanager.googleapis.com": route } = stand.routes;
  let isFirst = true;
  all.bench.road.routes["certificatemanager.googleapis.com"] = async (request) => {
    if (isFirst && request.method === "POST") {
      isFirst = false;
      await renew(certificate);
      // Somebody else wakes it as well. Two never work on the same one.
      await runDelivery(all.bench.server.services, { id });
    }
    return route!(request);
  };
  expect(await run(id, stand)).toMatchObject({ state: "there", version: 2 });
  expect(print(await stand.served())).toBe(await printOf(certificate));
});

test("who may only issue certificates cannot send their keys somewhere, and nothing tells the key", async () => {
  const { bench, at } = all;
  const { boss, server } = bench;
  const stand = placeStands.netscaler();
  const { id, certificate, connection, made } = await sent(stand);
  await run(id, stand);
  const dev = await join(server, boss, "Dev");
  await boss.call(projects.grant, {
    ...at,
    body: {
      principal: { kind: "user", id: dev.person.id },
      rules: [{ effect: "allow", actions: ["project.read", "certificates.read", "certificates.issue"] }],
    },
  } as never);
  const place = { kind: stand.kind, connection, settings: { server: "other" } };
  expect(await refused(dev.call(deliveries.create, { ...at, certificate, body: place }))).toBe("not_allowed");
  expect(await refused(dev.call(deliveries.look, { ...at, certificate, body: place }))).toBe("not_allowed");
  const settings = { settings: { server: "mine" } };
  expect(await refused(dev.call(deliveries.update, { ...at, delivery: id, body: settings }))).toBe("not_allowed");
  expect((await dev.call(deliveries.list, { ...at, query: { certificate } })).items).toHaveLength(1);
  await dev.call(deliveries.run, { ...at, delivery: id });

  // One place takes one certificate.
  const second = await issue();
  const same = { ...place, settings: made.settings, replace: true };
  expect(await refused(boss.call(deliveries.create, { ...at, certificate: second, body: same }))).toBe(
    "already_exists",
  );
  // A connection that is used stays.
  expect(await refused(boss.call(connections.delete, { connection }))).toBe("in_use");

  const { key } = await pairOf(certificate);
  const secret = key.split("\n")[1]!;
  const said = JSON.stringify([
    await boss.call(deliveries.list, { ...at, query: {} }),
    (await boss.call(audit.list, { query: { limit: 100 } })).items,
    (await boss.call(events.list, { ...at, query: { limit: 200 } })).items,
  ]);
  expect(said).not.toContain(secret);
  expect(said).not.toContain("ns-password");

  await boss.call(deliveries.delete, { ...at, delivery: id });
  expect(print(await stand.served())).toBe(await printOf(certificate));
  expect(await refused(boss.call(deliveries.run, { ...at, delivery: id }))).toBe("not_found");
});

test("a delivery that moves leaves the old place as it is", async () => {
  const { bench, at } = all;
  const [here, there] = [placeStands["azure-key-vault"](), placeStands["azure-key-vault"]()];
  const { id, certificate } = await sent(here);
  await run(id, here);
  const first = print(await here.served());
  const { "shop.vault.azure.net": route } = there.routes;
  bench.road.routes["other.vault.azure.net"] = route!;
  const settings = { vault: "other", name: "web" };
  await bench.boss.call(deliveries.update, { ...at, delivery: id, body: { settings } });
  await renew(certificate);
  expect(await run(id, there)).toMatchObject({ state: "there", settings });
  expect(print(await there.served())).toBe(await printOf(certificate));
  expect(print(await here.served())).toBe(first);
});

test("a key that a place does not take is refused at once, and so is a wrong name", async () => {
  const { bench, at } = all;
  const stand = placeStands.imperva();
  bench.road.use(stand);
  const connection = (await bench.connect(stand)).id;
  const body = { names: ["ed.example.com"], keyKind: "ed25519" };
  const { certificate } = await bench.boss.call(certificates.create, { ...at, body } as never);
  const place = { kind: stand.kind, connection, settings: stand.settings };
  const call = (settings: Record<string, unknown>) =>
    bench.boss.call(deliveries.create, { ...at, certificate: certificate!.id, body: { ...place, settings } });
  expect(await refused(call(stand.settings))).toBe("invalid_request");
  expect(await refused(call({ site: "not a number" }))).toBe("invalid_request");
});

test("Panorama: the new one is on the firewalls before the old one is deleted anywhere", async () => {
  const stand = paloAlto(true, "branches");
  const { id, certificate } = await sent(stand);
  expect(await run(id, stand)).toMatchObject({ state: "there", version: 1 });
  expect(print(await stand.served())).toBe(await printOf(certificate));
  await renew(certificate);
  expect(await run(id, stand)).toMatchObject({ state: "there", version: 2, leftovers: 0 });
  expect(print(await stand.served())).toBe(await printOf(certificate));
  expect(stand.held()).toHaveLength(1);
});

test("a certificate for those who ask for its name leaves the usual one alone", async () => {
  const stand = placeStands.netscaler();
  const usual = await pairOf(await issue(40));
  await stand.intrude(usual);
  const { id, certificate } = await sent({ ...stand, settings: { server: "shop", sni: true } });
  expect(await run(id, stand)).toMatchObject({ state: "there" });
  const first = await printOf(certificate);
  expect((stand.held() as string[]).map(print).sort()).toEqual([first, print(usual.certificate)].sort());
  await renew(certificate);
  expect(await run(id, stand)).toMatchObject({ state: "there", version: 2, leftovers: 0 });
  expect((stand.held() as string[]).map(print)).not.toContain(first);
  expect(print(await stand.served())).toBe(print(usual.certificate));

  const balancer = await placeStands["aws-elastic-load-balancer"](usual);
  all.ends.push(balancer.stop!);
  const extra = await sent({ ...balancer, settings: { ...balancer.settings, extra: true } });
  expect(await run(extra.id, balancer)).toMatchObject({ state: "there" });
  await renew(extra.certificate);
  expect(await run(extra.id, balancer)).toMatchObject({ state: "there", version: 2, leftovers: 0 });
  expect(print(await balancer.served())).toBe(print(usual.certificate));
  expect((await balancer.held()).map(print)).toContain(await printOf(extra.certificate));
}, 60_000);
