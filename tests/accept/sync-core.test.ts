import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { sql } from "drizzle-orm";
import { work } from "../../apps/api/src/jobs";
import { checkConnections } from "../../apps/api/src/modules/connections";
import { dueSyncs, runSync } from "../../apps/api/src/modules/syncs/engine";
import { join, refused } from "../support/server";
import { standIns } from "../support/services";
import type { StandIn } from "../support/services/stand-in";
import { type SyncBench, syncBench } from "../support/syncs";

const { syncs, secrets } = contract;
let bench: SyncBench;
let github: StandIn;
beforeAll(async () => {
  bench = await syncBench();
}, 30_000);
afterAll(() => bench.server.stop());
const fresh = async () => {
  github = await standIns.github!();
  bench.road.use(github);
  await bench.execute(sql`delete from syncs`);
};

test("the plan comes first and names everything it would delete, and only what was seen is done", async () => {
  await fresh();
  const { boss, project, road } = bench;
  for (const name of ["OLD_ONE", "OLD_TWO"]) github.there.set(name, "x");
  const path = await bench.folder({ API_KEY: "one", OLD_TWO: "ours" });
  const { id } = await bench.prepare("github", github, path, { deletes: "all" });
  const plan = await bench.plan(id);
  expect(plan.changes).toEqual([
    { key: "OLD_ONE", change: "delete", reason: "not-ours" },
    { key: "SOMEBODY_ELSES", change: "delete", reason: "not-ours" },
    { key: "OLD_TWO", change: "update", reason: "cannot-tell" },
    { key: "API_KEY", change: "create", reason: "new" },
  ]);
  expect(road.writes).toEqual([]);
  const start = (plan: string) => boss.call(syncs.start, { project, sync: id, body: { plan } });
  expect((await refused(boss.call(syncs.run, { project, sync: id, body: {} }))).code).toBe("conflict");

  // Somebody adds a name between the look and the yes.
  github.there.set("ANOTHER", "x");
  const old = await refused(start(plan.id));
  expect(old.code).toBe("conflict");
  expect(old.details.plan.counts.delete).toBe(3);
  await start(old.details.plan.id);
  // And once more between the yes and the run.
  github.there.set("LAST_MOMENT", "x");
  expect(await bench.run(id)).toMatchObject({ state: "asks" });
  expect(road.writes).toEqual([]);
  expect((await bench.start(id)).state).toBe("in-step");
  expect(github.there.values).toEqual({ API_KEY: "one", OLD_TWO: "ours" });
});

test("turning a sync off leaves the other side as it is, unless deletion is chosen", async () => {
  await fresh();
  const { boss, project, road } = bench;
  const path = await bench.folder({ API_KEY: "one" });
  const first = await bench.prepare("github", github, path);
  await bench.start(first.id);
  road.writes = [];
  await boss.call(syncs.update, { project, sync: first.id, body: { paused: true } });
  await bench.put(path, { API_KEY: "two" });
  await bench.run(first.id);
  await boss.call(syncs.delete, { project, sync: first.id });
  expect(road.writes).toEqual([]);
  expect(github.there.values).toMatchObject({ API_KEY: "one" });

  const second = await bench.prepare("github", github, path);
  await bench.start(second.id);
  await boss.call(syncs.delete, { project, sync: second.id, query: { remove: "true" } });
  expect(await bench.get(second.id)).toMatchObject({ removing: true });
  await runSync(bench.server.services, { id: second.id, check: true });
  expect(github.there.values).toEqual({ SOMEBODY_ELSES: "theirs" });
  expect((await refused(bench.get(second.id))).code).toBe("not_found");
});

test("nobody can carry out through a sync what they may not read", async () => {
  await fresh();
  const { boss, project, server } = bench;
  const path = await bench.folder({ API_KEY: "one" });
  await boss.call(secrets.write, {
    project,
    body: { environment: "prod", path: "/", secrets: [{ name: "MASTER", value: "production-value" }] },
  });
  const { id } = await bench.prepare("github", github, path);
  await bench.start(id);

  // Somebody who writes only here points at a value from there.
  const kim = await join(server, boss, "Kim");
  const rules = [
    { effect: "allow", actions: ["project.read", "secrets.*", "syncs.*", "folders.manage"], environments: ["dev"] },
  ];
  await boss.call(contract.projects.grant, {
    project,
    body: { principal: { kind: "user", id: kim.person.id }, rules, reason: "test" } as never,
  });
  await kim.call(secrets.write, {
    project,
    body: { environment: "dev", path, secrets: [{ name: "API_KEY", value: "$" + "{prod.MASTER}" }] },
  });
  expect(await bench.run(id, false)).toMatchObject({
    state: "asks",
    problem: "It would now also send values from prod/. Look at the plan and accept it again.",
  });
  expect(github.there.values.API_KEY).toBe("one");
  expect((await refused(kim.call(syncs.plan, { project, sync: id }))).code).toBe("not_allowed");
  // The boss may read both, so the boss can say yes.
  expect((await bench.start(id)).state).toBe("in-step");
  expect(github.there.values.API_KEY).toBe("production-value");

  // Now a change over there is a change here.
  await boss.call(secrets.write, {
    project,
    body: { environment: "prod", path: "/", secrets: [{ name: "MASTER", value: "next-value" }] },
  });
  await bench.run(id, false);
  expect(github.there.values.API_KEY).toBe("next-value");
});

test("an empty folder does not empty the other side by itself, and two syncs never fight over a name", async () => {
  await fresh();
  const { boss, project } = bench;
  const path = await bench.folder({ API_KEY: "one", OTHER: "two" });
  const { id } = await bench.prepare("github", github, path);
  await bench.start(id);
  await bench.remove(path, ["API_KEY", "OTHER"]);
  expect(await bench.run(id, false)).toMatchObject({ state: "asks", keys: ["API_KEY", "OTHER"] });
  expect(Object.keys(github.there.values)).toHaveLength(3);
  await bench.start(id);
  expect(github.there.values).toEqual({ SOMEBODY_ELSES: "theirs" });

  await bench.put(path, { API_KEY: "one" });
  await bench.run(id, false);
  const elsewhere = await bench.folder({ API_KEY: "mine", FREE: "yes" });
  const second = await bench.prepare("github", github, elsewhere);
  const clash = await refused(bench.plan(second.id));
  expect(clash).toMatchObject({ code: "invalid_request", details: { names: ["API_KEY"] } });
  await boss.call(syncs.update, { project, sync: second.id, body: { prefix: "B_" } });
  expect((await bench.start(second.id)).state).toBe("in-step");
  expect(github.there.values).toMatchObject({ API_KEY: "one", B_API_KEY: "mine", B_FREE: "yes" });
});

test("names that the service does not take stop the sync with the names, before anything is sent", async () => {
  await fresh();
  const path = await bench.folder({ GOOD: "1", "with-dash": "2" });
  const { id } = await bench.prepare("github", github, path);
  expect(await refused(bench.plan(id))).toMatchObject({
    message: expect.stringContaining("GitHub does not take these names."),
    details: { names: ["with-dash"] },
  });
  await bench.remove(path, ["with-dash"]);
  await bench.start(id);
  bench.road.writes = [];
  await bench.put(path, { GITHUB_TOKEN: "x", GOOD: "2" });
  expect(await bench.run(id, false)).toMatchObject({ state: "blocked", keys: ["GITHUB_TOKEN"] });
  expect(bench.road.writes).toEqual([]);
  // Fixing the name is enough. Nobody has to press anything.
  await bench.remove(path, ["GITHUB_TOKEN"]);
  expect((await bench.run(id, false)).state).toBe("in-step");
  expect(github.there.values.GOOD).toBe("2");
});

test("two workers at the same moment write once, and a change during a run is not forgotten", async () => {
  await fresh();
  const { road, server } = bench;
  const path = await bench.folder({ API_KEY: "one" });
  const { id } = await bench.prepare("github", github, path);
  await bench.start(id);
  await bench.put(path, { API_KEY: "two" });
  road.writes = [];
  await Promise.all([1, 2, 3].map(() => runSync(server.services, { id })));
  expect(road.writes).toHaveLength(1);

  const send = road.send;
  let once = true;
  const slow: typeof send = async (input, init) => {
    const answer = await send(input, init);
    if (once && init?.method === "PUT") {
      once = false;
      await bench.put(path, { API_KEY: "four" });
      // The job of this change finds the sync busy and goes home.
      await runSync(server.services, { id });
    }
    return answer;
  };
  await bench.put(path, { API_KEY: "three" });
  await runSync({ ...server.services, send: slow }, { id });
  expect(github.there.values.API_KEY).toBe("four");
  expect((await bench.get(id)).state).toBe("in-step");
});

test("what a protected folder gets from another service waits for approval", async () => {
  await fresh();
  const { boss, project } = bench;
  const vault = await bench.folder({ KEEP: "1" });
  const { id } = await bench.prepare("github", github, vault);
  // GitHub never shows values, so there is nothing to copy.
  expect((await refused(boss.call(syncs.bring, { project, sync: id, body: {} }))).code).toBe("invalid_request");
});

test("copying secrets in from the other side also waits for an approval", async () => {
  await fresh();
  const { boss, project, road, server } = bench;
  const render = await standIns.render!();
  road.use(render);
  const kim = await join(server, boss, "Approver");
  const approver = { kind: "user" as const, id: kim.person.id };
  await boss.call(contract.projects.grant, { project, body: { principal: approver, role: "admin" } });
  const path = await bench.folder({ HAVE: "ours" });
  const { id } = await bench.prepare("render", render, path);
  render.there.set("FROM_THERE", "theirs");
  const { id: policy } = await boss.call(contract.policies.create, {
    project,
    body: {
      kind: "change",
      name: "Guard",
      environments: ["dev"],
      path: `${path}/**`,
      steps: [{ approvers: [approver], needed: 1 }],
    },
  });
  const brought = await boss.call(syncs.bring, { project, sync: id, body: {} });
  const names = async () =>
    (await boss.call(secrets.list, { project, query: { environment: "dev", path } })).items.map((s) => s.name);
  expect(brought.written).toContain("FROM_THERE");
  expect(await names()).toEqual(["HAVE"]);
  await kim.call(contract.requests.review, {
    project,
    request: brought.requestId!,
    body: { decision: "approve", comment: "" },
  });
  expect(await names()).toContain("FROM_THERE");
  await boss.call(contract.policies.delete, { project, policy });
});

test("people hear once that a sync stopped and that its connection is broken, and events say both ends", async () => {
  await fresh();
  const { boss, project, road, server } = bench;
  const [admin, visitor] = [await join(server, boss, "Admin"), await join(server, boss, "Visitor")];
  const grant = (id: string, role: string) =>
    boss.call(contract.projects.grant, { project, body: { principal: { kind: "user", id }, role } });
  await grant(admin.person.id, "admin");
  await grant(visitor.person.id, "viewer");
  const heard = async (client: { call: typeof boss.call }) =>
    (await client.call(contract.notices.list, {})).items.map((notice) => notice.kind);
  const newest = await boss.call(contract.events.list, { project, query: { last: "true", limit: 1 } });
  const after = newest.items[0]!.id;
  const told = async () =>
    (
      await boss.call(contract.events.list, { project, query: { after, kinds: "sync.failed,sync.recovered" } })
    ).items.map(({ kind, data }) => `${kind} ${data.state ?? ""}`.trim());
  const { id } = await bench.prepare("github", github, await bench.folder({ KEY: "one" }));
  await bench.start(id);
  // A service that is away for a moment is no news, and one that stays away is.
  road.trouble = "down";
  for (let i = 0; i < 3; i++) await bench.run(id);
  expect(await told()).toEqual([]);
  for (let i = 0; i < 3; i++) await bench.run(id);
  expect(await told()).toEqual(["sync.failed down"]);
  road.trouble = "none";
  await bench.run(id);
  expect(await told()).toEqual(["sync.failed down", "sync.recovered"]);

  road.trouble = "denied";
  for (let i = 0; i < 3; i++) await bench.run(id);
  expect((await told()).slice(2)).toEqual(["sync.failed refused"]);
  const { connection } = await bench.get(id);
  await checkConnections(server.services, { id: connection.id });
  await checkConnections(server.services, { id: connection.id });
  expect(await heard(admin)).toEqual(["sync-failed", "sync-failed"]);
  expect(await heard(boss)).toContain("connection-failing");
  expect((await heard(boss)).filter((kind) => kind === "connection-failing")).toHaveLength(1);
  expect(await heard(visitor)).toEqual([]);
  // Once the credential works again, what waited for it goes on by itself.
  road.trouble = "none";
  await checkConnections(server.services, { id: connection.id });
  const { rows } = await bench.execute(sql`select next_try_at <= now() as due from syncs where id = ${id}`);
  expect(rows[0]!.due).toBe(true);
});

// The last one: from here on a worker takes jobs beside the tests.
test("the worker runs it after a change, and looks again when it is time", async () => {
  await fresh();
  const { server, road } = bench;
  const path = await bench.folder({ API_KEY: "one" });
  const { id } = await bench.prepare("github", github, path);
  await bench.start(id);
  await work(server.services);
  await bench.put(path, { API_KEY: "by the worker" });
  const until = async (value: string) => {
    for (let i = 0; github.there.values.API_KEY !== value && i < 100; i++) await Bun.sleep(100);
    expect(github.there.values.API_KEY).toBe(value);
  };
  await until("by the worker");
  await Bun.sleep(300);

  github.there.set("API_KEY", "by hand");
  await dueSyncs(server.services);
  await Bun.sleep(1500);
  expect(github.there.values.API_KEY).toBe("by hand");
  await bench.execute(sql`update syncs set checked_at = now() - interval '61 minutes'`);
  await dueSyncs(server.services);
  await until("by the worker");

  // After trouble the next try comes by itself.
  await Bun.sleep(300);
  road.trouble = "down";
  await bench.put(path, { API_KEY: "after the outage" });
  await Bun.sleep(2500);
  expect((await bench.get(id)).state).toBe("down");
  road.trouble = "none";
  await bench.execute(sql`update syncs set next_try_at = now() - interval '1 second'`);
  await dueSyncs(server.services);
  await until("after the outage");
}, 40_000);
