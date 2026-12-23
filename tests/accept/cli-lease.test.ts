import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { type CommandLine, commandLine, until } from "../support/cli";
import { ask, customerBench, fails } from "../support/customer";

const { dynamic } = contract;
let bench: Awaited<ReturnType<typeof customerBench>>;
let cli: CommandLine;
beforeAll(async () => {
  bench = await customerBench();
  const { boss, project, connection, server } = bench;
  const { token } = await boss.call(contract.tokens.create, { body: { name: "Laptop", days: 30 } });
  cli = commandLine(server.url, { HIRZ_TOKEN: token, HIRZ_PROJECT: project });
  const shared = { environment: "dev", usual: 60, longest: 3600 };
  await boss.call(dynamic.create, {
    project,
    body: { ...shared, name: "shop-orders", kind: "postgresql", connection: connection.id, settings: {} },
  });
  await boss.call(dynamic.create, {
    project,
    body: { ...shared, name: "servers", kind: "ssh", settings: { users: ["deploy"] } },
  });
}, 60_000);
afterAll(() => bench?.stop());

const print = (...names: string[]) => [
  "--",
  process.execPath,
  "-e",
  `for (const name of ${JSON.stringify(names)}) console.log(process.env[name])`,
];
const leases = async () =>
  (await bench.boss.call(dynamic.leases, { project: bench.project, query: { all: "true" } })).items;

test("a program gets its own credential, and it is gone when the program is", async () => {
  const answer = await cli.run([
    "lease",
    "shop-orders",
    "--as",
    "url=DATABASE_URL",
    ...print("DATABASE_URL", "SHOP_ORDERS_USERNAME", "SHOP_ORDERS_URL", "HIRZ_TOKEN"),
  ]);
  expect(answer).toMatchObject({ code: 0, problems: "" });
  const [url, user, second, token] = answer.out.trim().split("\n");
  expect(new URL(url!).username).toBe(user!);
  expect([second, token]).toEqual(["undefined", "undefined"]);
  expect(await fails(ask(url!, "select 1"))).not.toBe("");
  expect((await leases())[0]).toMatchObject({ state: "ended", name: user });
});

test("it lasts as long as the program does, and a signal ends both", async () => {
  // It lasts a minute, and after 40 seconds it is made longer. The test looks at the first renewal that is due.
  const child = cli.start([
    "lease",
    "shop-orders",
    "--for",
    "60",
    "--",
    process.execPath,
    "-e",
    "console.log(process.env.SHOP_ORDERS_URL); setInterval(() => {}, 1000); process.on('SIGTERM', () => process.exit(7))",
  ]);
  const reader = child.stdout.getReader();
  const url = new TextDecoder().decode((await reader.read()).value).trim();
  expect(await ask(url, "select * from orders")).toEqual([{ id: 1 }]);
  const [before] = await leases();
  const after = await until(async () => {
    const [now] = await leases();
    return now!.expiresAt > before!.expiresAt ? now : undefined;
  }, 50);
  expect(after.id).toBe(before!.id);
  child.kill("SIGTERM");
  expect(await child.exited).toBe(7);
  expect(await fails(ask(url, "select 1"))).not.toBe("");
}, 90_000);

test("files are there while the program runs, only for its owner, and nothing is overwritten", async () => {
  const look =
    "const { statSync, readFileSync } = require('node:fs'); console.log((statSync('id').mode & 0o777).toString(8), readFileSync('id', 'utf8').includes('PRIVATE KEY'), readFileSync('id-cert.pub', 'utf8').startsWith('ssh-'))";
  const files = ["--file", "privateKey=id", "--file", "certificate=id-cert.pub"];
  const answer = await cli.run(["lease", "servers", ...files, "--", process.execPath, "-e", look]);
  expect(answer).toMatchObject({ code: 0, out: "600 true true\n" });
  expect(existsSync(join(cli.folder, "id"))).toBe(false);

  writeFileSync(join(cli.folder, "id"), "mine");
  const refused = await cli.run(["lease", "servers", ...files, ...print("X")]);
  expect(refused.code).not.toBe(0);
  expect(statSync(join(cli.folder, "id")).size).toBe(4);
  const wrong = await cli.run(["lease", "servers", "--as", "nothing=X", ...print("X")]);
  expect(wrong.code).toBe(2);
  expect(wrong.problems).toContain("privateKey");
  expect((await cli.run(["lease", "servers"])).code).toBe(2);
  expect((await cli.run(["lease", "servers", "--for", "soon", "--reveal"])).code).toBe(2);
  // Nobody can take a certificate back, so it stays until its end. Everything else has ended.
  expect((await leases()).filter(({ dynamic }) => dynamic.name !== "servers").map(({ state }) => state)).toEqual([
    "ended",
    "ended",
  ]);
});

test("without a program it is printed once, and lives until its time is over", async () => {
  const answer = JSON.parse((await cli.run(["lease", "shop-orders", "--for", "5m", "--reveal", "--json"])).out);
  expect(await ask(answer.fields.url.value, "select * from orders")).toEqual([{ id: 1 }]);
  expect(Date.parse(answer.expiresAt) - Date.now()).toBeGreaterThan(280_000);
  await bench.boss.call(dynamic.end, { project: bench.project, lease: answer.id, body: {} });
});
