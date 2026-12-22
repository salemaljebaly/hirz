import { afterAll, beforeAll, expect, test } from "bun:test";
import { environment } from "@hirz/config";
import { contract } from "@hirz/contracts";
import { auditWords } from "@hirz/db";
import { sql } from "drizzle-orm";
import { cleanUp } from "../../apps/api/src/modules/cleanup";
import { join, owner, refused, type TestServer, testServer } from "../support/server";

const { audit, organizations, projects } = contract;
let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
beforeAll(async () => {
  server = await testServer();
  boss = await owner(server, "Boss");
}, 30_000);
afterAll(() => server.stop());
const run = (text: ReturnType<typeof sql>) => server.database.system.execute(text);
const find = async (query: Record<string, unknown>, who = boss) => (await who.call(audit.list, { query })).items;

test("search finds words anywhere, and filters go together", async () => {
  for (const name of ["Billing", "Shop"]) await boss.call(projects.create, { body: { name } });
  await refused(boss.call(projects.get, { project: "nowhere_%" }));
  const kim = await join(server, boss, "Kim Käse");
  await refused(kim.call(organizations.invite, { body: { email: "friend@example.com" } }));
  const targets = async (query: Record<string, unknown>) => (await find(query)).map((e) => e.target);
  expect(await targets({ search: "billing" })).toEqual(["Billing"]);
  expect(await targets({ search: "KÄSE", outcome: "refused" })).toHaveLength(1);
  // Signs that mean something to the database are only letters here.
  expect(await targets({ search: "%%%" })).toEqual([]);
  expect(await targets({ search: "re_%" })).toEqual(["nowhere_%"]);
  expect(await targets({ search: "' or true --" })).toEqual([]);
  expect((await find({ action: "projects.*" })).map((e) => e.action)).toEqual([
    "projects.get",
    "projects.create",
    "projects.create",
  ]);
  expect(await find({ action: "organizations.invite", outcome: "refused", actor: kim.person.id })).toHaveLength(1);
  const [first] = await find({ search: "billing" });
  expect(await find({ search: first!.requestId })).toEqual([first!]);
  const near = (ms: number) => new Date(Date.parse(first!.at) + ms).toISOString();
  expect(await find({ search: "billing", from: near(-1000), to: near(1000) })).toHaveLength(1);
  expect(await find({ search: "billing", to: near(-1000) })).toEqual([]);
  expect((await refused(boss.call(audit.list, { query: { search: "ab" } }))).code).toBe("invalid_request");
  // Another organisation finds nothing of this.
  const other = await owner(server, "Other");
  expect(await find({ search: "billing" }, other)).toEqual([]);
  expect(await find({ after: first!.id, limit: 200 }, other)).toEqual([]);
});

test("an export holds every event of the filter once, and no cell runs as a formula", async () => {
  const org = boss.organization.id;
  await run(sql`insert into audit_events (id, org_id, actor_kind, actor_id, actor_name, action, outcome, target, request_id, details)
    select uuidv7(make_interval(secs => -g)), ${org}, 'user', 'u', 'Bulk, "quoted"', 'bulk.write', 'allowed', '=1+' || g, 'r' || g, '{"a":"b\\nc"}'
    from generate_series(1, 2500) g`);
  const take = async (format: "csv" | "jsonl", who = boss) => {
    const response = await who.fetch(`/v1/audit/export?format=${format}&action=bulk.write`);
    return { response, text: await response.text() };
  };
  const { response, text } = await take("jsonl");
  expect(response.headers.get("content-disposition")).toMatch(/attachment; filename="audit-[\d-]+\.jsonl"/);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const events = text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(events).toHaveLength(2500);
  expect(new Set(events.map((e) => e.id)).size).toBe(2500);
  expect(events.map((e) => e.id)).toEqual(
    events
      .map((e) => e.id)
      .toSorted()
      .reverse(),
  );
  const { text: csv } = await take("csv");
  const lines = csv.trim().split("\n");
  expect(lines).toHaveLength(2501);
  expect(lines[0]).toStartWith("id,at,actor,");
  expect(lines[1]).toContain(`,"Bulk, ""quoted""",`);
  expect(lines[1]).toContain(",'=1+1,");
  expect((await find({ action: "audit.export" })).map((e) => e.details.format)).toEqual(["csv", "jsonl"]);
  const kim = await join(server, boss, "Reader");
  expect((await take("csv", kim as never)).response.status).toBe(403);
});

test("events past their time are deleted, but not before the other system got them", async () => {
  const org = boss.organization.id;
  await boss.call(organizations.update, { body: { settings: { auditRetentionDays: 30 } } });
  await run(sql`insert into audit_events (id, org_id, at, actor_kind, actor_id, actor_name, action, outcome, request_id)
    select uuidv7(make_interval(days => -d)), ${org}, now() - make_interval(days => d), 'user', 'u', 'Old', 'old.' || d, 'allowed', 'r'
    from unnest(array[10, 40, 50]) d`);
  const { id } = await boss.call(audit.createStream, {
    body: { kind: "http", name: "Late", settings: { url: "https://logs.example" } },
  });
  await run(sql`insert into audit_waiting select org_id, ${id}, id from audit_events where action = 'old.50'`);
  const left = async () => (await find({ action: "old.*" })).map((e) => e.action);
  await cleanUp(server.services);
  expect(await left()).toEqual(["old.10", "old.50"]);
  await boss.call(audit.deleteStream, { stream: id });
  await cleanUp(server.services);
  expect(await left()).toEqual(["old.10"]);
});

/** Ten million rows take minutes to write, so the everyday run uses fewer. `HIRZ_TEST_ROWS=10000000` is the real one. */
const count = Number(environment().HIRZ_TEST_ROWS ?? 300_000);
test(`the first page over ${count} rows comes in under a second at p95`, async () => {
  const org = boss.organization.id;
  const { rows: definitions } = await run(
    sql`select indexname as name, indexdef as made from pg_indexes where tablename = 'audit_events' and indexname not like '%pkey'`,
  );
  const names = definitions as { name: string; made: string }[];
  const admin = server.database.admin;
  for (const { name } of names) await admin(`drop index "${name}"`);
  // The oldest hundredth belongs to one machine that is gone, and one row in 50 000 is a needle.
  await admin(`insert into audit_events (id, org_id, at, project_id, actor_kind, actor_id, actor_name, action, outcome, target, ip, request_id)
    select uuidv7(make_interval(secs => -3 * g)), '${org}', now() - make_interval(secs => 3 * g), ('00000000-0000-4000-8000-' || lpad((g % 40)::text, 12, '0'))::uuid, 'user',
      case when g > ${count * 0.99} then 'gone' else 'u' || g % 500 end,
      case when g > ${count * 0.99} then 'Decommissioned runner' else 'Person ' || g % 500 end,
      (array['secrets.list','secrets.get','secrets.write','projects.get','machines.enter'])[1 + g % 5],
      case when g % 1000 = 0 then 'refused' else 'allowed' end,
      case when g % 50000 = 7 then 'prod:/needle/KEY_' || g else 'env' || g % 7 || ':/app/KEY_' || g % 9999 end,
      '10.0.' || g % 200 || '.' || g % 250, md5(g::text)::uuid::text
    from generate_series(1, ${count}) g`);
  for (const { made } of names) await admin(made);
  await admin("vacuum analyze audit_events");
  const at = (share: number) => new Date(Date.now() - 3000 * count * share).toISOString();
  const questions: Record<string, unknown>[] = [
    {},
    { search: "secrets.write" },
    { search: "needle" },
    { search: "Decommissioned" },
    { search: "decommissioned", action: "secrets.write" },
    { search: "KEY_1234" },
    { search: "10.0.17.17" },
    { search: "nothing like this" },
    { search: "Person 0", outcome: "refused" },
    { actor: "gone" },
    { actor: "u77", action: "secrets.write" },
    { outcome: "refused" },
    { action: "machines.*", from: at(0.6), to: at(0.5) },
    { search: "Person 42", from: at(0.9), to: at(0.8) },
  ];
  const times: { ms: number; question: string }[] = [];
  for (let round = 0; round < 5; round++)
    for (const query of questions) {
      const start = performance.now();
      const items = await find(query);
      times.push({ ms: performance.now() - start, question: JSON.stringify(query) });
      if (!JSON.stringify(query).includes("nothing")) expect([query, items.length > 0]).toEqual([query, true]);
    }
  times.sort((a, b) => a.ms - b.ms);
  const p95 = times[Math.floor(times.length * 0.95)]!;
  console.log(
    `p50 ${times[Math.floor(times.length / 2)]!.ms.toFixed(0)} ms, p95 ${p95.ms.toFixed(0)} ms, slowest ${times.at(-1)!.ms.toFixed(0)} ms ${times.at(-1)!.question}`,
  );
  expect(p95.ms).toBeLessThan(1000);
}, 3_600_000);

test("the index is on the words that the search asks for", async () => {
  const { rows } = await run(
    sql`explain select 1 from audit_events where org_id = ${boss.organization.id} and ${auditWords} ilike '%needle%'`,
  );
  expect(JSON.stringify(rows)).toContain("audit_events_words");
});
