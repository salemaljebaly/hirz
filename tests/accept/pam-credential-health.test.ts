import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { leases, logins, accountSessions as rows } from "@hirz/db";
import { eq, sql } from "drizzle-orm";
import { Client as Pg } from "pg";
import { dueSessions } from "../../apps/api/src/modules/accounts/ends";
import { checkLogins } from "../../apps/api/src/modules/accounts/health";
import { endLease } from "../../apps/api/src/modules/dynamic/engine";
import { runRotation } from "../../apps/api/src/modules/rotations/engine";
import { type AccountBench, accountBench } from "../support/accounts";
import { ask, fails, madeIn } from "../support/customer";
import { refused } from "../support/server";

const { accountSessions, accounts, notices } = contract;
let bench: AccountBench;
beforeAll(async () => {
  bench = await accountBench();
}, 60_000);
afterAll(() => bench?.stop(), 60_000);

const system = () => bench.server.database.system;
const login = (password: string, user = bench.role) => {
  const { host, port, database } = bench.shop;
  return ask({ host, port, database, user, password }, "select 1");
};
const end = (session: string) => bench.nour.call(accountSessions.end, { project: bench.project, session });
const show = (session: string) => bench.nour.call(accountSessions.credential, { project: bench.project, session });
const account = (name: string) => bench.boss.call(accounts.get, { project: bench.project, account: name });

test("a credential that a person saw is changed when their session ends", async () => {
  const { id: template } = await bench.template({ show: true });
  await bench.add("seen-db", "postgresql", bench.database, { template });
  const { session } = await bench.start("seen-db");
  const { fields } = await show(session.id);
  expect(fields).toMatchObject({ username: { value: bench.role, secret: false }, password: { secret: true } });
  const seen = fields.password!.value;
  await login(seen);
  expect(await account("seen-db")).toMatchObject({ exposed: 1, running: 1 });

  await end(session.id);
  expect(await bench.get(session.id)).toMatchObject({ shown: true, credential: "changing" });
  await runRotation(bench.server.services, { id: bench.rotation });
  await dueSessions(bench.server.services);
  expect(await bench.get(session.id)).toMatchObject({ credential: "changed" });
  expect(await fails(login(seen))).toContain("authentication failed");
  expect(await bench.password()).not.toBe(seen);
  await login(await bench.password());
  expect(await account("seen-db")).toMatchObject({ exposed: 0, running: 0 });
  expect((await refused(show(session.id))).code).toBe("conflict");
}, 60_000);

test("one that nobody saw stays, unless the template says otherwise", async () => {
  await bench.add("quiet-db", "postgresql", bench.database);
  const { session } = await bench.start("quiet-db");
  expect((await refused(show(session.id))).code).toBe("not_allowed");
  const before = await bench.password();
  await end(session.id);
  expect(await bench.get(session.id)).toMatchObject({ shown: false, credential: "none" });
  await runRotation(bench.server.services, { id: bench.rotation });
  expect(await bench.password()).toBe(before);

  const { id: template } = await bench.template({ change: "after" });
  await bench.add("fresh-db", "postgresql", bench.database, { template });
  const { session: other } = await bench.start("fresh-db");
  await end(other.id);
  await runRotation(bench.server.services, { id: bench.rotation });
  await dueSessions(bench.server.services);
  expect(await bench.get(other.id)).toMatchObject({ shown: false, credential: "changed" });
  expect(await bench.password()).not.toBe(before);
}, 60_000);

test("a credential that nothing can change is not shown", async () => {
  await bench.write({ BY_HAND: "typed-by-hand" });
  const { id: template } = await bench.template({ show: true });
  const settings = { ...bench.database, username: "postgres", password: bench.source("BY_HAND") };
  const no = await refused(bench.add("hand-db", "postgresql", settings, { template }));
  expect(no.message).toContain("nothing changes this one");
}, 60_000);

test("people hear about a credential that stays as it was", async () => {
  const { session } = await bench.start("seen-db");
  await show(session.id);
  await end(session.id);
  // The database is gone for longer than an hour.
  await system()
    .update(rows)
    .set({ endedAt: sql`now() - interval '61 minutes'`, startedAt: sql`now() - interval '2 hours'` })
    .where(eq(rows.id, session.id));
  await system().execute(sql`update rotations set rotated_at = now() - interval '3 hours'`);
  await dueSessions(bench.server.services);
  expect(await bench.get(session.id)).toMatchObject({ credential: "failed" });
  const { items } = await bench.boss.call(notices.list, {} as never);
  expect(items.find(({ kind }) => kind === "account-unchanged")).toMatchObject({ data: { name: "seen-db" } });

  // It works again, and then nobody has to do anything any more.
  await runRotation(bench.server.services, { id: bench.rotation });
  await dueSessions(bench.server.services);
  expect(await bench.get(session.id)).toMatchObject({ credential: "changed" });
}, 60_000);

test("a dynamic secret makes a credential for one session, which ends with it", async () => {
  const { boss, project, connection, shop } = bench;
  await boss.call(contract.dynamic.create, {
    project,
    body: {
      ...{ name: "shop-role", kind: "postgresql", connection: connection.id, environment: "dev", path: "/db" },
      settings: { schema: "public", rights: "read" },
    },
  } as never);
  const from = (part: string) => ({ dynamic: "shop-role", part });
  const settings = { ...bench.database, username: from("username"), password: from("password") };
  const made = await bench.add("own-db", "postgresql", settings);
  expect(made).toMatchObject({ health: "works", changes: "lease" });
  const { session, token } = await bench.start("own-db");
  const client = new Pg(await bench.door(token));
  client.on("error", () => undefined);
  await client.connect();
  const [{ who } = { who: "" }] = (await client.query<{ who: string }>("select current_user as who")).rows;
  expect(who).toStartWith("hirz_");
  expect(await shop.is(who)).toBe(true);
  await end(session.id);
  const { rows: left } = await system().execute<{ id: string }>(sql`select id from leases where state <> 'ended'`);
  for (const { id } of left) await endLease(bench.server.services, { id });
  await dueSessions(bench.server.services);
  expect(await shop.is(who)).toBe(false);
  expect(await madeIn(shop.url)).toEqual([]);
  expect(await system().select().from(leases).where(sql`state <> 'ended'`)).toEqual([]);
}, 60_000);

test("once a day every account is tried, and people hear when one stops working", async () => {
  const { shop, role, boss } = bench;
  const due = () => system().update(logins).set({ nextCheckAt: sql`now()` });
  const password = await bench.password();
  await ask(shop.url, `alter role ${role} password 'changed-elsewhere'`);
  await due();
  await checkLogins(bench.server.services);
  expect(await account("quiet-db")).toMatchObject({ health: "broken" });
  expect((await account("quiet-db")).problem).toContain("authentication failed");
  expect((await account("quiet-db")).problem).not.toContain(password);
  const { items } = await boss.call(notices.list, {} as never);
  expect(items.filter(({ kind }) => kind === "account-failed").length).toBeGreaterThan(0);

  await ask(shop.url, `alter role ${role} password '${password}'`);
  await due();
  await checkLogins(bench.server.services);
  expect(await account("quiet-db")).toMatchObject({ health: "works", problem: null });
}, 60_000);
