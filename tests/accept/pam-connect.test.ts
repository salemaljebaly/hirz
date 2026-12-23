import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join as pathOf } from "node:path";
import { contract } from "@hirz/contracts";
import { type AccountBench, accountBench } from "../support/accounts";
import { type CommandLine, commandLine, until } from "../support/cli";
import { ask } from "../support/customer";
import { samples } from "../support/guide";
import { sshServer } from "../support/ssh-server";

const { accountSessions, tokens } = contract;
let bench: AccountBench;
let machine: Awaited<ReturnType<typeof sshServer>>;
let cli: CommandLine;
beforeAll(async () => {
  [bench, machine] = await Promise.all([accountBench(), sshServer()]);
  await bench.write({ SSH_KEY: machine.privateKey });
  const { id: template } = await bench.template({ never: ["drop *"], needsReason: true });
  await bench.add("web-1", "ssh", { ...machine.settings, privateKey: bench.source("SSH_KEY") });
  await bench.add("shop-db", "postgresql", bench.database);
  await bench.add("careful-db", "postgresql", bench.database, { template });
  cli = commandLine(bench.server.url, { HIRZ_PROJECT: bench.project });
  const { token } = await bench.nour.call(tokens.create, { body: { name: "Laptop", days: 30 } });
  expect((await cli.run(["login", "--token-stdin"], token)).code).toBe(0);
  // The programs of OpenSSH, from an image, because not every machine has them.
  const bin = pathOf(cli.folder, "bin");
  mkdirSync(bin);
  for (const name of ["ssh", "scp"]) {
    const run = `docker run --rm -i --network host -v ${cli.folder}:${cli.folder} -v /tmp:/tmp -w ${cli.folder} --entrypoint ${name}`;
    writeFileSync(pathOf(bin, name), `#!/bin/sh\nexec ${run} linuxserver/openssh-server:latest "$@"\n`);
    chmodSync(pathOf(bin, name), 0o755);
  }
  cli.env.PATH = `${bin}:${cli.env.PATH}`;
}, 120_000);
afterAll(async () => {
  await machine?.stop();
  await bench?.stop();
}, 60_000);
const newest = async () =>
  (await bench.boss.call(accountSessions.list, { project: bench.project, query: {} })).items[0]!;

test("without a name it lists what one may open", async () => {
  const items = await cli.json(["connect"]);
  expect(items.map(({ name }: { name: string }) => name)).toEqual(["careful-db", "shop-db", "web-1"]);
  expect((await cli.run(["connect"])).out).toMatch(/shop-db +PostgreSQL +dev:\/db/);
});

test("the program for a database starts by itself and finds its way", async () => {
  const typed = await cli.run(["connect", "shop-db"], "select current_user, count(*) from orders;\n");
  expect(typed).toMatchObject({ code: 0, problems: "" });
  expect(typed.out).toContain(bench.role);
  expect(await newest()).toMatchObject({
    account: { name: "shop-db" },
    who: { name: "Nour" },
    ended: { why: "closed" },
  });
  const own = await cli.run(["connect", "shop-db", "--", "psql", "{url}", "-Atc", "select 40 + 2"]);
  expect(own).toMatchObject({ code: 0, out: "42\n" });
  expect((await cli.run(["connect", "shop-db", "--", "sh", "-c", "exit 9"])).code).toBe(9);
}, 60_000);

test("nothing on this machine knows the password", async () => {
  const password = await bench.password();
  const { out } = await cli.run(["connect", "shop-db", "--", "sh", "-c", "env; cat /proc/$PPID/environ"]);
  expect(out).toContain("PGHOST=127.0.0.1");
  expect(out).not.toContain(password);
  const token = /hzv_\w+/.exec(out);
  expect(token).toBeNull();
}, 60_000);

test("one statement, with a reason where somebody wants one", async () => {
  const no = await cli.run(["connect", "careful-db", "--run", "select 1"]);
  expect(no.problems).toContain("Say why you need it.");
  const run = (text: string) => cli.run(["connect", "careful-db", "--reason", "Ticket 7", "--run", text]);
  expect(await run("select 40 + 2 as n")).toMatchObject({ code: 0, out: "n\n42\n" });
  const bad = await run("drop table orders");
  expect(bad.code).toBe(4);
  expect(bad.problems).toContain("not allowed here");
  expect(await ask(bench.shop.url, "select count(*)::int as n from orders")).toEqual([{ n: 1 }]);
  expect(await newest()).toMatchObject({ reason: "Ticket 7", refused: 1, state: "ended" });
  expect(await cli.run(["connect", "web-1", "--run", "echo hello; exit 5"])).toMatchObject({ code: 5, out: "hello\n" });
}, 60_000);

test("ssh and scp know the server by the name of its account", async () => {
  const { out, code } = await cli.run(["connect", "web-1", "--", "ssh", "web-1", "whoami; exit 4"]);
  expect({ out, code }).toEqual({ out: "deploy\n", code: 4 });
  writeFileSync(pathOf(cli.folder, "report.txt"), "all of it");
  const copied = await cli.run(["connect", "web-1", "--", "scp", "report.txt", "web-1:/config/report.txt"]);
  expect(copied).toMatchObject({ code: 0 });
  expect(await machine.run("cat", "/config/report.txt")).toBe("all of it");
}, 60_000);

test("a person gets a terminal, and learns why it ends", async () => {
  // `script` gives it a terminal, as a window on a screen would.
  const line = `stty cols 100 rows 30; ${process.execPath} ${pathOf(import.meta.dir, "../../apps/cli/src/main.ts")} connect web-1`;
  const child = Bun.spawn(["script", "-qec", line, "/dev/null"], {
    ...{ cwd: cli.folder, env: { ...cli.env, TERM: "xterm" } },
    ...{ stdin: "pipe", stdout: "pipe", stderr: "pipe" },
  });
  let out = "";
  const reading = (async () => {
    for await (const part of child.stdout) out += new TextDecoder().decode(part);
  })();
  await until(async () => (await newest()).state === "active");
  await Bun.sleep(500);
  child.stdin.write("stty size; echo a''live\r");
  await child.stdin.flush();
  await until(() => out.includes("alive"));
  expect(out).toContain("30 100");
  const { id } = await newest();
  await bench.boss.call(accountSessions.end, { project: bench.project, session: id });
  await child.exited;
  await reading;
  expect(out).toContain("Somebody ended this session.");
}, 60_000);

test("a port stays open for programs with windows until somebody ends it", async () => {
  const child = cli.start(["connect", "shop-db", "--wait", "--json"]);
  const { value } = await child.stdout.getReader().read();
  const { host, port, url } = JSON.parse(new TextDecoder().decode(value));
  expect(url).toStartWith("postgresql://");
  expect(await ask({ host, port, user: "x", database: "x" }, "select 1 as one")).toEqual([{ one: 1 }]);
  expect((await newest()).state).toBe("active");
  child.kill("SIGINT");
  expect(await child.exited).toBe(0);
  expect(await newest()).toMatchObject({ state: "ended", ended: { why: "closed" } });
}, 60_000);

test("docs/accounts.md: every command does what the page says", async () => {
  const bin = pathOf(cli.folder, "bin");
  const programs = {
    hirz: `exec ${process.execPath} ${import.meta.dir}/../../apps/cli/src/main.ts "$@"`,
    // It refuses a server that is newer than itself.
    pg_dump: `exec docker run --rm --network host --entrypoint pg_dump postgres:19 "$@"`,
  };
  for (const [name, run] of Object.entries(programs)) {
    writeFileSync(pathOf(bin, name), `#!/bin/sh\n${run}\n`);
    chmodSync(pathOf(bin, name), 0o755);
  }
  writeFileSync(pathOf(cli.folder, "report.pdf"), "a report");
  const said: string[] = [];
  for (const text of samples("docs/accounts.md", "sh")) {
    const child = Bun.spawn(["sh", "-euc", `exec 2>&1\n${text.includes("--wait") ? `exec ${text}` : text}`], {
      ...{ cwd: cli.folder, env: cli.env, stdin: "ignore", stdout: "pipe" },
    });
    if (text.includes("--wait")) {
      const port = /--port (\d+)/.exec(text)![1];
      const url = `postgresql://hirz@127.0.0.1:${port}/${bench.database.database}`;
      expect(await until(() => ask(url, "select 40 + 2 as n").catch(() => undefined))).toEqual([{ n: 42 }]);
      child.kill("SIGINT");
    } else
      expect([text, await child.exited, await new Response(child.stdout).text()]).toEqual([
        text,
        0,
        expect.any(String),
      ]);
    said.push(text);
    await child.exited;
  }
  expect(said).toHaveLength(5);
  expect(readFileSync(pathOf(cli.folder, "shop.sql"), "utf8")).toContain("CREATE TABLE public.orders");
}, 90_000);
