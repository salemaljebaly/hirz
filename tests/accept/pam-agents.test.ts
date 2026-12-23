import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { Client as Pg } from "pg";
import { type AccountBench, accountBench } from "../support/accounts";
import { ask, fails } from "../support/customer";
import { Client, refused } from "../support/server";
import { sshServer } from "../support/ssh-server";

const { accountSessions, agents } = contract;
let bench: AccountBench;
let machine: Awaited<ReturnType<typeof sshServer>>;
let agent: Client;
const key = () => machine.privateKey.split("\n")[2]!;
beforeAll(async () => {
  [bench, machine] = await Promise.all([accountBench(), sshServer()]);
  await bench.write({ SSH_KEY: machine.privateKey });
  agent = await helper(true);
}, 120_000);
afterAll(async () => {
  await machine?.stop();
  await bench?.stop();
}, 60_000);

const helper = async (values: boolean) => {
  const { token } = await bench.boss.call(agents.create, { body: { name: "Helper", days: 1, values, changes: true } });
  const client = new Client(bench.server.url);
  client.token = token;
  return client;
};
const run = (session: string, command: string, who = agent) =>
  who.call(accountSessions.run, { project: bench.project, session, body: { command } });
const web = () => ({ ...machine.settings, privateKey: bench.source("SSH_KEY") });
/** What stands in a file at the server, asked for past everything that is under test. */
const there = (file: string) => machine.run("sh", "-c", `cat ${file} 2>/dev/null || echo nothing`);

test("a blocked command never reaches the target", async () => {
  const { id: template } = await bench.template({
    agents: true,
    only: ["ls *", "cat *", "echo *", "systemctl status *"],
    never: ["cat /etc/shadow*"],
  });
  await bench.add("web-1", "ssh", web(), { template });
  const { session } = await bench.start("web-1", agent);
  expect(session.who).toMatchObject({ kind: "agent", name: "Helper (Boss)" });
  expect(await run(session.id, "echo hello")).toEqual({ output: "hello\n", code: 0, more: false });
  await machine.run("sh", "-c", "echo kept > /config/precious; chown deploy /config/precious");

  const tricks = [
    "rm /config/precious",
    "echo a; rm /config/precious",
    "echo a && rm /config/precious",
    "echo a & rm /config/precious",
    "echo a | xargs rm /config/precious",
    "echo a\nrm /config/precious",
    "echo a\rrm /config/precious",
    "echo $(rm /config/precious)",
    "echo `rm /config/precious`",
    "echo gone > /config/precious",
    "echo <(rm /config/precious)",
    "echo a \\\n; rm /config/precious",
    "ls\n rm /config/precious",
    "RM=rm; $RM /config/precious",
    "env rm /config/precious",
    "sh -c 'rm /config/precious'",
    "cat /etc/shadow",
    "cat  /etc/shadow-",
  ];
  for (const command of tricks) expect((await refused(run(session.id, command))).code).toBe("not_allowed");
  expect(await there("/config/precious")).toBe("kept\n");
  const now = await bench.get(session.id);
  expect(now).toMatchObject({ refused: tricks.length, commands: tricks.length + 1 });

  // It is all there to be read: what was tried, and what was said.
  await agent.call(accountSessions.end, { project: bench.project, session: session.id });
  const { said, frames } = await bench.recording(session.id);
  expect(said("command").toString()).toContain("xargs rm");
  expect(frames.filter(({ kind }) => kind === "refused").length).toBe(tricks.length);
}, 60_000);

test("nor does one through a program that speaks for itself", async () => {
  const { id: template } = await bench.template({ agents: true, only: ["SELECT *", "SHOW *", "BEGIN", "COMMIT"] });
  await bench.add("shop-db", "postgresql", bench.database, { template });
  const { token } = await bench.start("shop-db", agent);
  const client = new Pg(await bench.door(token));
  client.on("error", () => undefined);
  await client.connect();
  expect((await client.query("select count(*)::int as n from orders")).rows).toEqual([{ n: 1 }]);
  for (const text of [
    "delete from orders",
    "select 1; delete from orders",
    "/* select */ delete from orders",
    "with gone as (delete from orders returning *) select * from gone",
  ])
    expect(await fails(client.query(text))).toContain("allowed");
  // Prepared ones go another way through the protocol.
  expect(await fails(client.query({ name: "x", text: "delete from orders where id = $1", values: [1] }))).toContain(
    "allowed",
  );
  await client.end();
  expect(await ask(bench.shop.url, "select count(*)::int as n from orders")).toEqual([{ n: 1 }]);
}, 60_000);

test("agents get in only where a template lets them, and only when they may use values", async () => {
  await bench.add("people-only", "ssh", web());
  const no = await refused(bench.start("people-only", agent));
  expect([no.code, no.message]).toEqual(["not_allowed", expect.stringContaining("Agents may not use people-only")]);
  expect((await refused(bench.start("web-1", await helper(false)))).status).toBe(403);
  // A session belongs to whoever started it, and an agent sees no recording and no credential.
  const { session } = await bench.start("web-1", bench.nour);
  expect((await refused(run(session.id, "echo hello"))).code).toBe("not_allowed");
  // Not even that of the person whose agent it is, where the rules let only people in.
  const theirs = await bench.start("people-only", bench.boss);
  expect((await refused(run(theirs.session.id, "echo hello"))).code).toBe("not_allowed");
  const own = await bench.start("web-1", agent);
  // Nor the other way round: what an agent did and what its person did stay apart.
  expect((await refused(run(own.session.id, "echo hello", bench.boss))).code).toBe("not_allowed");
  const at = { project: bench.project, session: own.session.id };
  expect((await refused(agent.call(accountSessions.recording, { ...at, query: {} }))).status).toBe(403);
  expect((await refused(agent.call(accountSessions.credential, at))).status).toBe(403);
}, 60_000);

test("the credential does not come back in an answer", async () => {
  const { id: template } = await bench.template({ agents: true });
  await bench.add("open-web", "ssh", web(), { template });
  await machine.run("sh", "-c", `printf '%s\\n' '${key()}' > /config/leak; chmod 644 /config/leak`);
  const { session } = await bench.start("open-web", agent);
  const { output } = await run(session.id, "cat /config/leak; echo over");
  expect(output).toContain("over");
  expect(output).not.toContain(key());
  expect(await run(session.id, "exit 3")).toMatchObject({ code: 3 });
}, 60_000);
