import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { inOrganization } from "@hirz/db";
import { sql } from "drizzle-orm";
import { Jobs, queues } from "../../apps/api/src/core/jobs";
import { makeLog } from "../../apps/api/src/core/log";
import { work } from "../../apps/api/src/jobs";
import { start } from "../../apps/api/src/services";
import { owner, type TestServer, testServer } from "../support/server";

let server: TestServer;
let me: Awaited<ReturnType<typeof owner>>;
const data = (id: string) => ({ orgId: me.organization.id, kind: "test", id });
const send = (id: string, fail = false) =>
  inOrganization(server.services.app, me.organization.id, async (tx) => {
    const job = await server.services.jobs.send(tx, "mail.send", data(id));
    if (fail) throw new Error("rolled back");
    return job;
  });
const until = async (check: () => Promise<boolean>, seconds: number) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await Bun.sleep(200)) if (await check()) return;
  throw new Error(`Nothing after ${seconds} seconds.`);
};
const runs = async (job: string) =>
  (await server.database.system.execute<{ n: number }>(sql`select count(*)::int as n from runs where job = ${job}`))
    .rows[0]!.n;
beforeAll(async () => {
  server = await testServer();
  me = await owner(server);
  const { Client } = await import("pg");
  const admin = new Client({ connectionString: server.database.url });
  await admin.connect();
  await admin.query("create table runs (job uuid, pid int); grant all on runs to hirz_system");
  await admin.end();
}, 60_000);
afterAll(() => server.stop());
const worker = (mode: "hang" | "work") =>
  Bun.spawn(["bun", `${import.meta.dir}/../support/job-worker.ts`, server.database.url, mode], {
    stdout: "pipe",
    stderr: "inherit",
  });

test("a job enqueued in a transaction that rolls back never runs", async () => {
  await send("gone", true).catch(() => {});
  const { rows } = await server.database.system.execute<{ n: number }>(
    sql`select count(*)::int as n from jobs.job where name = 'mail.send'`,
  );
  expect(rows[0]!.n).toBe(0);
  expect(await send("kept")).toBeString();
  await server.database.system.execute(sql`delete from jobs.job where name = 'mail.send'`);
});

test("a worker killed in the middle of a job runs it again exactly once more and finishes", async () => {
  const job = (await send("killed"))!;
  const first = worker("hang");
  await until(async () => (await runs(job)) === 1, 20);
  first.kill("SIGKILL");
  await first.exited;
  const second = worker("work");
  await until(
    async () =>
      (await server.database.system.execute<{ state: string }>(sql`select state from jobs.job where id = ${job}`))
        .rows[0]?.state === "completed",
    60,
  );
  await Bun.sleep(1500);
  expect(await runs(job)).toBe(2);
  second.kill("SIGKILL");
}, 90_000);

test("a job that always fails lands in the dead letters, is shown, and can be tried again", async () => {
  const jobs = new Jobs(
    server.database.url,
    makeLog("error", () => {}),
    { worker: true, watchSeconds: 1 },
  );
  await jobs.start();
  await jobs.boss.updateQueue("mail.send", { retryLimit: 1, retryDelay: 1, retryBackoff: false });
  let healthy = false;
  let handled = 0;
  await jobs.boss.work("mail.send", { pollingIntervalSeconds: 0.5 }, async () => {
    if (!healthy) throw new Error("always");
    handled++;
  });
  await send("broken");
  const failed = async () => (await me.call(contract.jobs.failed)).items;
  await until(async () => (await failed()).length === 1, 40);
  const [item] = await failed();
  expect(item).toMatchObject({ job: "mail.send", details: { id: "broken" } });
  const other = await owner(server, "Stranger");
  expect((await other.call(contract.jobs.failed)).items).toEqual([]);
  healthy = true;
  await me.call(contract.jobs.retry, { job: item!.id });
  await until(async () => handled === 1, 20);
  expect(await failed()).toEqual([]);
  await jobs.stop();
}, 90_000);

test("everything the clock starts runs through, although the clock brings nothing along", async () => {
  const said: string[] = [];
  const services = await start(server.config, { worker: true, mail: async () => {}, log: (line) => said.push(line) });
  await work(services);
  const sent = new Map<string, string>();
  for (const [name, { schedule }] of Object.entries(queues))
    if (schedule) sent.set((await services.jobs.boss.send(name))!, name);
  expect(sent.size).toBeGreaterThan(10);
  const states = async () =>
    (
      await server.database.system.execute<{ id: string; state: string }>(
        sql`select id, state from jobs.job where id = any(${sql.param([...sent.keys()])}::uuid[])`,
      )
    ).rows;
  await until(async () => (await states()).every(({ state }) => !["created", "active"].includes(state)), 40);
  await services.stop();
  expect((await states()).filter(({ state }) => state !== "completed").map(({ id }) => sent.get(id))).toEqual([]);
  expect(said.filter((line) => line.includes("A job failed"))).toEqual([]);
}, 60_000);
