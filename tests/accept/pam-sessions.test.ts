import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { contract } from "@hirz/contracts";
import { accountSessionParts, accountSessions as rows } from "@hirz/db";
import { and, eq, sql } from "drizzle-orm";
import { Client as Pg } from "pg";
import { dueSessions } from "../../apps/api/src/modules/accounts/ends";
import { type AccountBench, accountBench } from "../support/accounts";
import { until } from "../support/cli";
import { fails } from "../support/customer";
import { refused } from "../support/server";
import { sshServer } from "../support/ssh-server";

const { accountSessions, projects } = contract;
let bench: AccountBench;
let machine: Awaited<ReturnType<typeof sshServer>>;
beforeAll(async () => {
  [bench, machine] = await Promise.all([accountBench(), sshServer()]);
  await bench.write({ SSH_KEY: machine.privateKey });
  await bench.add("web-1", "ssh", { ...machine.settings, privateKey: bench.source("SSH_KEY") });
  await bench.add("shop-db", "postgresql", bench.database);
}, 120_000);
afterAll(async () => {
  await machine?.stop();
  await bench?.stop();
}, 60_000);

const system = () => bench.server.database.system;
const set = (id: string, what: Record<string, unknown>) => system().update(rows).set(what).where(eq(rows.id, id));
/** A terminal that keeps everything that it got. */
async function terminal(token: string) {
  const joined = await bench.join(token, "terminal");
  const got: Buffer[] = [];
  joined.stream.on("data", (data: Buffer) => got.push(Buffer.from(data)));
  const all = () => Buffer.concat(got);
  const typed: string[] = [];
  return {
    ...joined,
    all,
    typed,
    async type(text: string, wanted: string) {
      typed.push(text);
      joined.stream.write(text);
      await until(() => all().includes(wanted), 30);
    },
  };
}
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");

test("a recording plays back every byte in order", async () => {
  const { session, token } = await bench.start("web-1");
  const shell = await terminal(token);
  expect(shell.hello.title).toBe("SSH");
  await shell.type("echo h''ello; stty size\n", "40 120");
  expect(shell.all().toString()).toContain("hello");
  // Everything that can come, and more of it than fits in one part.
  await shell.type("stty raw -echo; head -c 3000000 /dev/urandom; echo d''one\n", "done");
  expect(shell.all().length).toBeGreaterThan(3_000_000);
  shell.say({ size: { columns: 90, rows: 20 } });
  await shell.type("stty sane; stty size\n", "20 90");
  shell.close();
  await bench.nour.call(accountSessions.end, { project: bench.project, session: session.id });

  const { frames, said } = await bench.recording(session.id);
  expect(said("out").length).toBe(shell.all().length);
  expect(digest(said("out"))).toBe(digest(shell.all()));
  expect(said("in").toString()).toBe(shell.typed.join(""));
  expect(said("size").toString()).toBe("120x4090x20");
  expect(frames.every(({ at }, n) => !n || at >= frames[n - 1]!.at)).toBe(true);
}, 90_000);

test("it is stored encrypted, and nobody can change it without anybody noticing", async () => {
  const { session, token } = await bench.start("web-1");
  const shell = await terminal(token);
  await shell.type("echo the-word-$((40+2))\n", "the-word-42");
  await Bun.sleep(700);
  await shell.type("echo the-word-$((40+3))\n", "the-word-43");
  await bench.nour.call(accountSessions.end, { project: bench.project, session: session.id });
  expect((await bench.recording(session.id)).said("out").toString()).toContain("the-word-43");

  const mine = eq(accountSessionParts.sessionId, session.id);
  const parts = await system().select().from(accountSessionParts).where(mine).orderBy(accountSessionParts.number);
  expect(parts.length).toBeGreaterThan(1);
  for (const { sealed } of parts) expect(sealed.includes("the-word")).toBe(false);
  const read = async () =>
    (await refused(bench.boss.call(accountSessions.recording, { project: bench.project, session: session.id }))).code;
  const [one, two] = parts as [(typeof parts)[0], (typeof parts)[0]];
  const put = (number: number, sealed: Buffer) =>
    system()
      .update(accountSessionParts)
      .set({ sealed })
      .where(and(mine, eq(accountSessionParts.number, number)));
  await put(one.number, two.sealed);
  expect(await read()).not.toBe("");
  await put(one.number, one.sealed);
  await system()
    .delete(accountSessionParts)
    .where(and(mine, eq(accountSessionParts.number, one.number)));
  expect(await read()).toBe("failed");
}, 60_000);

/** How long it takes until everybody who is connected is cut off. */
async function cutOff(stop: (id: string) => Promise<unknown>, most = 2000) {
  const [ssh, db] = [await bench.start("web-1"), await bench.start("shop-db")];
  const shell = await terminal(ssh.token);
  await shell.type("while true; do date; sleep 0.1; done\n", "202");
  const at = await bench.door(db.token);
  const client = new Pg(at);
  client.on("error", () => undefined);
  await client.connect();
  const slow = fails(client.query("select pg_sleep(60)"));
  // Until all of it is stored. Whatever is stored later counts as somebody being there.
  await Bun.sleep(1200);
  for (const { session } of [ssh, db]) {
    const over = session === ssh.session ? shell.over : slow;
    const from = performance.now();
    await stop(session.id);
    const why = await over;
    expect(performance.now() - from).toBeLessThan(most);
    if (session === ssh.session) expect(why).toStartWith("ended:");
    else expect(why).not.toBe("");
  }
  for (const { token } of [ssh, db]) expect(await fails(bench.join(token, "program"))).toContain("ended");
  return [ssh.session.id, db.session.id] as const;
}
const ended = async (id: string) => (await bench.get(id)).ended;

test("ending a session cuts everybody off within two seconds", async () => {
  const { boss, project } = bench;
  const [ssh] = await cutOff((session) => boss.call(accountSessions.end, { project, session }));
  expect(await ended(ssh)).toEqual({ why: "stopped", by: "Boss" });
}, 60_000);

test("so does an end from another server, the end of the time, and nobody being there", async () => {
  const [other] = await cutOff((id) => set(id, { state: "ended", endedWhy: "stopped", endedAt: new Date() }));
  expect(await ended(other)).toMatchObject({ why: "stopped" });
  const late = await cutOff((id) => set(id, { endsAt: sql`now()`, startedAt: sql`now() - interval '1 hour'` }));
  for (const id of late) await until(async () => (await ended(id))?.why === "time", 5);
  const idle = await cutOff((id) => set(id, { usedAt: sql`now() - interval '16 minutes'` }));
  for (const id of idle) await until(async () => (await ended(id))?.why === "idle", 5);
}, 90_000);

test("whoever loses the right to start one loses the one that runs", async () => {
  const { boss, project, nour } = bench;
  const { items } = await boss.call(projects.access, { project });
  const grant = items.find(({ principal }) => principal.id === nour.person.id)!;
  const { session, token } = await bench.start("web-1");
  const shell = await terminal(token);
  await boss.call(projects.revoke, { project, grant: grant.id });
  expect(await shell.over).toBe("ended:rights");
  await until(async () => (await ended(session.id))?.why === "rights", 5);
  await boss.call(projects.grant, {
    project,
    body: { principal: { kind: "user", id: nour.person.id }, rules: grant.rules as never },
  });
}, 60_000);

test("a token is worth nothing in a network that the organisation does not allow", async () => {
  const { token } = await bench.start("web-1");
  const shell = await terminal(token);
  const database = bench.server.database;
  await database.admin(`update organizations set settings = settings || '{"allowedNetworks":["10.9.0.0/16"]}'`);
  try {
    expect(await fails(bench.join(token, "terminal"))).toContain("does not allow your network");
  } finally {
    await database.admin("update organizations set settings = settings - 'allowedNetworks'");
  }
  // The one that was there goes on, until it says something that is no message.
  await shell.type("echo a''live\n", "alive");
  shell.say(null as never);
  expect(await shell.over).toContain("no message of a session");
}, 60_000);

test("nothing happens that cannot be recorded", async () => {
  const { session, token } = await bench.start("web-1");
  const shell = await terminal(token);
  await shell.type("echo a''live\n", "alive");
  await bench.server.database.admin("alter table account_session_parts rename to away");
  try {
    shell.stream.write("while true; do date; sleep 0.1; done\n");
    expect(await shell.over).toBe("ended:failed");
  } finally {
    await bench.server.database.admin("alter table away rename to account_session_parts");
  }
  await until(async () => (await ended(session.id))?.why === "failed", 5);
}, 60_000);

test("a job ends what no server looks after any more, and forgets old recordings", async () => {
  const { session } = await bench.start("web-1");
  await set(session.id, { usedAt: sql`now() - interval '16 minutes'` });
  await dueSessions(bench.server.services);
  expect(await ended(session.id)).toEqual({ why: "idle", by: null });

  const { session: other, token } = await bench.start("web-1");
  const shell = await terminal(token);
  await shell.type("echo a''live\n", "alive");
  await bench.nour.call(accountSessions.end, { project: bench.project, session: other.id });
  await bench.recording(other.id);
  await set(other.id, { keepUntil: sql`now()` });
  await dueSessions(bench.server.services);
  expect(await bench.get(other.id)).toMatchObject({ recorded: false });
  const left = await system().select().from(accountSessionParts).where(eq(accountSessionParts.sessionId, other.id));
  expect(left).toEqual([]);
}, 60_000);

test("commands that a template refuses never reach the other side, and people hear about it", async () => {
  const { boss, project } = bench;
  const { id: template } = await bench.template({ never: ["DROP *", "delete from orders"], needsReason: true });
  await bench.add("careful-db", "postgresql", bench.database, { template });
  expect((await refused(bench.start("careful-db"))).message).toContain("Say why");
  const { session, token } = await bench.start("careful-db", bench.nour, { reason: "A report" });
  const client = new Pg(await bench.door(token));
  await client.connect();
  for (const text of ["drop table orders", "select 1; DROP table orders", "/* x */ Delete from  orders"])
    expect(await fails(client.query(text))).toContain("not allowed");
  expect((await client.query("select count(*)::int as n from orders")).rows).toEqual([{ n: 1 }]);
  await client.end();
  await until(async () => (await bench.get(session.id)).refused === 3, 5);
  const { items } = await boss.call(contract.events.list, { project } as never);
  expect(items.map(({ kind }: { kind: string }) => kind)).toContain("session.refused");
}, 60_000);
