import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createServer } from "node:net";
import { contract, type StreamKind } from "@hirz/contracts";
import { sql } from "drizzle-orm";
import { deliverAudit } from "../../apps/api/src/modules/audit/streams";
import { network } from "../support/clouds";
import { join, owner, refused, type TestServer, testServer } from "../support/server";

const { audit, projects } = contract;
type Got = { host: string; path: string; headers: Headers; text: string };
let got: Got[] = [];
let status = 200;
const take = async (request: Request) => {
  const { host, pathname, search } = new URL(request.url);
  const text = await request.text();
  if (host === "login.microsoftonline.com") return Response.json({ access_token: "azure-access", expires_in: 3600 });
  if (status !== 200) return new Response("the secret header was wrong", { status });
  got.push({ host, path: pathname + search, headers: request.headers, text });
  if (pathname.endsWith("/_bulk"))
    return Response.json({ errors: true, items: [{ create: { status: 201 } }, { create: { status: 409 } }] });
  return new Response("{}", { status: 200 });
};
const hosts = [
  "logs.example",
  "hec.example",
  "http-intake.logs.datadoghq.eu",
  "elastic.example",
  "ingest.example",
  "login.microsoftonline.com",
];

let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
beforeAll(async () => {
  const routes = Object.fromEntries(hosts.map((host) => [host, take]));
  server = await testServer({ HIRZ_ALLOW_PRIVATE_TARGETS: "true" }, { send: network(routes) });
  boss = await owner(server, "Boss");
}, 30_000);
afterAll(() => server.stop());
beforeEach(async () => {
  got = [];
  status = 200;
  await server.database.system.execute(sql`delete from audit_streams`);
});
const make = (kind: StreamKind, settings: Record<string, unknown>) =>
  boss.call(audit.createStream, { body: { kind, name: kind, settings } });
const run = (text: ReturnType<typeof sql>) => server.database.system.execute(text);
/** As if some seconds had passed. */
const later = () => run(sql`update audit_streams set next_try_at = null`);
const deliver = async () => {
  await server.database.admin("update audit_events set at = at - interval '1 minute'");
  await deliverAudit(server.services);
};
const stream = async () => (await boss.call(audit.streams, {})).items[0]!;
const lines = (text: string) =>
  text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

test("an outage of an hour loses no event and keeps the order", async () => {
  await make("http", { url: "https://logs.example/in", headers: { authorization: "Bearer stream-password" } });
  await boss.call(projects.create, { body: { name: "Before" } });
  await deliver();
  expect(got.flatMap((g) => lines(g.text)).map((e) => e.target)).toContain("Before");
  got = [];
  status = 503;
  const names = Array.from({ length: 40 }, (_, i) => `During ${i}`);
  for (const [i, name] of names.entries()) {
    await boss.call(projects.create, { body: { name } });
    if (i % 10 === 0) {
      await deliver();
      await later();
    }
  }
  const down = await stream();
  expect(down).toMatchObject({ waiting: 40, lastError: "The address refused: 503 (503)." });
  expect(down.failingSince).toBeTruthy();
  expect(JSON.stringify(down)).not.toContain("stream-password");
  // Tries get rarer while it is down.
  const { rows } = await run(sql`select failures, busy_until from audit_streams`);
  expect(rows[0]).toMatchObject({ failures: 4, busy_until: null });
  status = 200;
  await later();
  // Two workers at the same instant send everything once.
  await Promise.all([deliver(), deliver()]);
  const events = got.flatMap((g) => lines(g.text));
  expect(events.map((e) => e.target)).toEqual(names);
  expect(got[0]!.headers.get("authorization")).toBe("Bearer stream-password");
  expect(await stream()).toMatchObject({ waiting: 0, failingSince: null, lastError: null });
});

test("a target that stops in the middle goes on where it stopped, in pieces that fit", async () => {
  await make("http", { url: "https://logs.example/in", format: "list" });
  const big = "x".repeat(3000);
  await run(sql`with made as (insert into audit_events (org_id, actor_kind, actor_id, actor_name, action, outcome, target, request_id, details)
      select ${boss.organization.id}, 'user', 'u', 'U', 'bulk', 'allowed', g::text, 'r', jsonb_build_object('note', ${big}::text) from generate_series(1, 1200) g returning id, org_id)
    insert into audit_waiting select org_id, (select id from audit_streams), id from made`);
  await deliver();
  const targets = got
    .flatMap((g) => JSON.parse(g.text))
    .filter((e) => e.action === "bulk")
    .map((e) => Number(e.target));
  expect(targets).toEqual(Array.from({ length: 1200 }, (_, i) => i + 1));
  expect(got.length).toBeGreaterThan(3);
  for (const { text } of got) expect(text.length).toBeLessThan(1_000_000);
});

test("while it is paused events wait, and a refused request never reaches the target as allowed", async () => {
  const { id } = await make("http", { url: "https://logs.example/in" });
  await boss.call(audit.updateStream, { stream: id, body: { paused: true } });
  const kim = await join(server, boss, "Kim");
  await refused(kim.call(contract.organizations.invite, { body: { email: "friend@example.com" } }));
  await deliver();
  expect(got).toEqual([]);
  expect((await stream()).waiting).toBeGreaterThan(0);
  await boss.call(audit.updateStream, { stream: id, body: { paused: false } });
  await deliver();
  const events = got.flatMap((g) => lines(g.text));
  expect(events.findLast((e) => e.action === "organizations.invite")).toMatchObject({
    outcome: "refused",
    actor: { name: "Kim" },
  });
  // Somebody else's events never travel along.
  got = [];
  const other = await owner(server, "Other");
  await other.call(projects.create, { body: { name: "Theirs" } });
  await deliver();
  expect(got).toEqual([]);
  expect((await refused(kim.call(audit.streams, {}))).code).toBe("not_allowed");
  expect((await other.call(audit.streams, {})).items).toEqual([]);
  expect((await refused(other.call(audit.deleteStream, { stream: id }))).code).toBe("not_found");
  // The password was typed for this address and is not sent to another.
  const next = await make("splunk", { url: "https://hec.example", token: "hec-token" });
  const moved = boss.call(audit.updateStream, { stream: next.id, body: { settings: { url: "https://logs.example" } } });
  expect((await refused(moved)).code).toBe("invalid_request");
});

test("each system gets its own form", async () => {
  const test = async (kind: StreamKind, settings: Record<string, unknown>) => {
    got = [];
    const { id } = await make(kind, settings);
    await boss.call(audit.testStream, { stream: id });
    return got[0]!;
  };
  const splunk = await test("splunk", { url: "https://hec.example/", token: "hec-token", index: "main" });
  expect([splunk.path, splunk.headers.get("authorization")]).toEqual(["/services/collector/event", "Splunk hec-token"]);
  expect(lines(splunk.text)[0]).toMatchObject({ index: "main", source: "hirz", event: { action: "audit.testStream" } });
  const datadog = await test("datadog", { site: "datadoghq.eu", apiKey: "dd-key" });
  expect(datadog.headers.get("dd-api-key")).toBe("dd-key");
  expect(JSON.parse(datadog.text)[0]).toMatchObject({ ddsource: "hirz", status: "info" });
  const elastic = await test("elastic", { url: "https://elastic.example", apiKey: "es-key" });
  const [create, event] = lines(elastic.text);
  expect(create).toEqual({ create: { _index: "hirz-audit", _id: event.id } });
  const azure = await test("azure", {
    endpoint: "https://ingest.example",
    rule: "dcr-1",
    stream: "Custom-Hirz_CL",
    tenant: "t",
    clientId: "c",
    clientSecret: "azure-client-secret",
  });
  expect(azure.path).toBe("/dataCollectionRules/dcr-1/streams/Custom-Hirz_CL?api-version=2023-01-01");
  expect(azure.headers.get("authorization")).toBe("Bearer azure-access");
  status = 401;
  const { id } = await make("splunk", { url: "https://hec.example", token: "wrong" });
  expect((await refused(boss.call(audit.testStream, { stream: id }))).code).toBe("provider_failed");
});

test("syslog gets whole messages over a real connection, and a name cannot forge a second one", async () => {
  const parts: Buffer[] = [];
  const ended = Promise.withResolvers<void>();
  const syslog = createServer((socket) => {
    socket.on("data", (part) => parts.push(Buffer.from(part)));
    socket.on("end", () => {
      socket.end();
      ended.resolve();
    });
  });
  await new Promise<void>((done) => syslog.listen(0, "127.0.0.1", done));
  const { port } = syslog.address() as { port: number };
  await make("syslog", { host: "127.0.0.1", port, tls: false });
  await boss.call(projects.create, { body: { name: 'Evil"] \n<13>1 forged' } });
  await deliver();
  await ended.promise;
  let text = Buffer.concat(parts);
  const messages: string[] = [];
  while (text.length) {
    const space = text.indexOf(" ");
    const size = Number(text.subarray(0, space).toString());
    messages.push(text.subarray(space + 1, space + 1 + size).toString());
    text = text.subarray(space + 1 + size);
  }
  const mine = messages.find((m) => m.includes("projects.create"))!;
  expect(mine).toStartWith("<110>1 ");
  expect(mine).toContain('target="Evil\\"\\]');
  expect(mine).not.toContain("\n");
  syslog.close();
  // Nobody listens any more, so it waits.
  await boss.call(projects.create, { body: { name: "Waits" } });
  await deliver();
  expect(await stream()).toMatchObject({ lastError: "The syslog server cannot be reached." });
  expect((await stream()).waiting).toBeGreaterThan(0);
});
