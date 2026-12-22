import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { contract, type WebhookKind } from "@hirz/contracts";
import { sql } from "drizzle-orm";
import { deliverWebhooks } from "../../apps/api/src/modules/events/deliver";
import { plant } from "../support/canaries";
import { network } from "../support/clouds";
import { join, owner, refused, type TestServer, testServer } from "../support/server";

const { webhooks, projects, secrets, folders } = contract;
type Got = { path: string; headers: Headers; text: string };
let got: Got[] = [];
let status = 200;
/** Gives up in the middle of a run, as a process that is killed does. */
let stopAfter = Number.POSITIVE_INFINITY;
const take = async (request: Request) => {
  if (status !== 200 || got.length >= stopAfter) return new Response("no", { status: status === 200 ? 503 : status });
  got.push({ path: new URL(request.url).pathname, headers: request.headers, text: await request.text() });
  return new Response("ok");
};
const events = () => got.map(({ text }) => JSON.parse(text));

let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
let project: string;
beforeAll(async () => {
  const routes = Object.fromEntries(["hooks.example", "hooks.slack.com", "teams.example"].map((h) => [h, take]));
  server = await testServer({ HIRZ_ALLOW_PRIVATE_TARGETS: "true" }, { send: network(routes) });
  boss = await owner(server, "Boss");
}, 30_000);
afterAll(() => server.stop());
beforeEach(async () => {
  [got, status, stopAfter] = [[], 200, Number.POSITIVE_INFINITY];
  ({ slug: project } = await boss.call(projects.create, { body: { name: "Shop", slug: `shop-${Date.now()}` } }));
});
const make = (kind: WebhookKind, settings: Record<string, unknown>, more = {}) =>
  boss.call(webhooks.create, { project, body: { kind, name: kind, settings, ...more } });
const here = { environment: "dev" };
const write = (name: string, value = plant(`value of ${name}`), more = {}) =>
  boss.call(secrets.write, { project, body: { ...here, ...more, secrets: [{ name, value }] } });
const deliver = () => deliverWebhooks(server.services, {});
const run = (text: ReturnType<typeof sql>) => server.database.system.execute(text);
/** As if the time until the next try had passed. */
const later = () => run(sql`update webhooks set next_try_at = null`);
const one = async () => (await boss.call(webhooks.list, { project })).items[0]!;

test("a receiver that fails for an hour gets every event, in order, once it is back", async () => {
  await make("http", { url: "https://hooks.example/in" });
  await write("BEFORE");
  await deliver();
  expect(events().map((e) => e.data.changes[0].name)).toEqual(["BEFORE"]);
  got = [];
  status = 500;
  const names = Array.from({ length: 30 }, (_, i) => `DURING_${i}`);
  for (const [i, name] of names.entries()) {
    await write(name);
    if (i % 10 === 0) {
      await deliver();
      await later();
    }
  }
  expect(await one()).toMatchObject({ waiting: 30, lastError: "The address refused: 500 (500)." });
  // While it waits for the next try, nobody knocks.
  await run(sql`update webhooks set next_try_at = now() + interval '5 minutes'`);
  status = 200;
  await deliver();
  expect(got).toEqual([]);
  await later();
  // It stops once more in the middle, and two workers start at the same instant.
  stopAfter = 12;
  await deliver();
  await later();
  stopAfter = Number.POSITIVE_INFINITY;
  await Promise.all([deliver(), deliver()]);
  expect(events().map((e) => e.data.changes[0].name)).toEqual(names);
  const ids = events().map((e) => Number(e.id));
  expect(ids).toEqual(names.map((_, i) => ids[0]! + i));
  expect(await one()).toMatchObject({ waiting: 0, failingSince: null, lastError: null });
  const { items } = await boss.call(webhooks.tries, { project, webhook: (await one()).id });
  expect(items.filter((t) => t.error).length).toBe(4);
});

test("a message is signed, says what changed, and holds no value", async () => {
  const { signingKey, id } = await make("http", {
    url: "https://hooks.example/in",
    headers: { authorization: plant("Bearer receiver-password") },
  });
  expect(JSON.stringify(await one())).not.toContain("receiver-password");
  expect(await one()).toMatchObject({ hasSecret: true, settings: { url: "https://hooks.example/in" } });
  const value = plant("the-secret-value-itself");
  await write("TOKEN", value);
  await write("TOKEN", `${value}-2`);
  await boss.call(secrets.write, {
    project,
    body: { ...here, secrets: [{ name: "TOKEN", newName: "KEY", comment: plant("comment nobody should see") }] },
  });
  // A personal value is seen by one person, so nobody hears about it.
  await boss.call(secrets.write, {
    project,
    body: { ...here, personal: true, secrets: [{ name: "KEY", value: "mine" }] },
  });
  await deliver();
  expect(events().map((e) => e.data.changes)).toEqual([
    [{ name: "TOKEN", path: "/", change: "created" }],
    [{ name: "TOKEN", path: "/", change: "updated" }],
    [{ name: "KEY", path: "/", change: "moved", from: { name: "TOKEN", path: "/" } }],
  ]);
  expect(events()[0]).toMatchObject({
    kind: "secrets.changed",
    by: { kind: "user", name: "Boss" },
    project: { slug: project },
    data: { environment: "dev", more: 0 },
  });
  for (const { text } of got) for (const no of ["secret-value", "nobody should see"]) expect(text).not.toContain(no);
  const check = (key: string, { headers, text }: Got) => {
    const said = `${headers.get("webhook-id")}.${headers.get("webhook-timestamp")}.${text}`;
    const mac = createHmac("sha256", Buffer.from(key.replace("whsec_", ""), "base64"))
      .update(said)
      .digest("base64");
    return headers.get("webhook-signature")!.split(" ").includes(`v1,${mac}`);
  };
  expect(got.map((g) => check(signingKey!, g))).toEqual([true, true, true]);
  expect(got[0]!.headers.get("authorization")).toContain("receiver-password");
  // For a day a new key and the old one both work.
  const { signingKey: fresh } = await boss.call(webhooks.renewKey, { project, webhook: id });
  got = [];
  await boss.call(webhooks.test, { project, webhook: id });
  expect([check(signingKey!, got[0]!), check(fresh, got[0]!)]).toEqual([true, true]);
  // The header was typed for this address and goes to no other.
  const moved = boss.call(webhooks.update, {
    project,
    webhook: id,
    body: { settings: { url: "https://teams.example/other" } },
  });
  expect((await refused(moved)).code).toBe("invalid_request");
});

test("a filter lets through what was asked for, and replay sends it again", async () => {
  await boss.call(folders.create, { project, body: { ...here, path: "/payments" } });
  const { id } = await make(
    "http",
    { url: "https://hooks.example/in" },
    { events: ["secrets.changed"], environments: ["d*"], path: "/payments/**" },
  );
  await write("OUTSIDE");
  await write("INSIDE", undefined, { path: "/payments" });
  await write("ELSEWHERE", undefined, { environment: "prod", path: "/" });
  await deliver();
  expect(events().map((e) => e.data.changes.map((c: { name: string }) => c.name))).toEqual([["INSIDE"]]);
  expect((await one()).waiting).toBe(0);
  const [first] = events();
  got = [];
  await boss.call(webhooks.replay, { project, webhook: id, body: { after: String(Number(first.id) - 1) } });
  await deliver();
  expect(events()).toEqual([first]);
  got = [];
  await boss.call(webhooks.update, { project, webhook: id, body: { paused: true } });
  await write("WHILE_PAUSED", undefined, { path: "/payments" });
  await deliver();
  expect(got).toEqual([]);
  expect((await one()).waiting).toBe(1);
  await boss.call(webhooks.update, { project, webhook: id, body: { paused: false } });
  await deliver();
  expect(events()[0].data.changes[0].name).toBe("WHILE_PAUSED");
});

test("whoever may not manage webhooks makes none, and nobody else's are there", async () => {
  const { id } = await make("http", { url: "https://hooks.example/in" });
  const kim = await join(server, boss, "Kim");
  await boss.call(projects.grant, {
    project,
    body: { principal: { kind: "user", id: kim.person.id }, role: "developer" },
  });
  expect((await refused(kim.call(webhooks.list, { project }))).code).toBe("not_allowed");
  const other = await owner(server, "Other");
  expect((await refused(other.call(webhooks.list, { project }))).code).toBe("not_found");
  const { slug: theirs } = await other.call(projects.create, { body: { name: "Theirs" } });
  expect((await refused(other.call(webhooks.delete, { project: theirs, webhook: id }))).code).toBe("not_found");
  const stranger = make("email", { to: ["stranger@example.com"] });
  expect((await refused(stranger)).message).toContain("not a member");
});
