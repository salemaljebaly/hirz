import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type CommandLine, signedIn, until } from "../support/cli";
import { owner, type TestServer, testServer } from "../support/server";

let server: TestServer;
let cli: CommandLine & { token: string };
const bun = process.execPath;
beforeAll(async () => {
  server = await testServer();
  cli = await signedIn(server, await owner(server));
  await cli.json(["set", "GREETING=hello", "PORT=4000", "NODE_OPTIONS=--require ./evil.js", "HIRZ_URL=http://evil"]);
});
afterAll(() => server.stop());

const show = (code: string) => ["run", "--", bun, "-e", code];

test("the program gets the secrets and not the token", async () => {
  const { out } = await cli.run(show("console.log(JSON.stringify(process.env))"), "", {
    HIRZ_TOKEN: cli.token,
    PORT: "1",
  });
  const env = JSON.parse(out);
  expect(env).toMatchObject({ GREETING: "hello", PORT: "4000", HIRZ_URL: server.url });
  expect(env.HIRZ_TOKEN).toBeUndefined();
  expect(out).not.toContain(cli.token);
  const own = await cli.run(["run", "--keep-own", "--", bun, "-e", "console.log(process.env.PORT)"], "", { PORT: "1" });
  expect(own.out.trim()).toBe("1");
});
test("names that change how programs are loaded are left out and named", async () => {
  const quiet = await cli.run(show("console.log(process.env.NODE_OPTIONS)"));
  expect(quiet.out.trim()).toBe("undefined");
  expect(quiet.problems).toContain("NODE_OPTIONS");
  expect(quiet.problems).not.toContain("evil");
});
test("arguments, input and the exit code pass through", async () => {
  writeFileSync(
    join(cli.folder, "echo.ts"),
    "process.stdin.on('data', (d) => { console.log(process.argv.slice(2).join('|'), String(d)); process.exit(7); })",
  );
  const answer = await cli.run(["run", "--", bun, "echo.ts", "--json", "a b"], "typed");
  expect(answer).toMatchObject({ code: 7 });
  expect(answer.out.trim()).toBe("--json|a b typed");
  expect((await cli.run(["run", "--", "no-such-program"])).code).toBe(127);
});
test("a signal reaches the program, which may finish its work", async () => {
  const child = cli.start(
    show(
      "process.on('SIGTERM', () => { console.log('closing'); process.exit(9) }); console.log('ready'); setInterval(() => {}, 1000)",
    ),
  );
  let out = "";
  const reading = (async () => {
    for await (const chunk of child.stdout) out += new TextDecoder().decode(chunk);
  })();
  await until(() => out.includes("ready"));
  child.kill("SIGTERM");
  expect(await child.exited).toBe(9);
  await reading;
  expect(out).toContain("closing");
  const killed = cli.start(show("console.log(process.pid); setInterval(() => {}, 1000)"));
  const reader = killed.stdout.getReader();
  process.kill(Number(new TextDecoder().decode((await reader.read()).value)), "SIGKILL");
  expect(await killed.exited).toBe(137);
});
test("with --watch it starts again when a secret changes, and not otherwise", async () => {
  const file = join(cli.folder, "starts.txt");
  writeFileSync(
    join(cli.folder, "app.ts"),
    `require("fs").appendFileSync(${JSON.stringify(file)}, process.env.GREETING + "\\n"); setInterval(() => {}, 1000);`,
  );
  const child = cli.start(["run", "--watch", "--every", "1", "--", bun, "app.ts"]);
  const starts = () => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : []);
  await until(() => starts().length === 1);
  await Bun.sleep(2500);
  expect(starts()).toEqual(["hello"]);
  await cli.json(["set", "GREETING=salam"]);
  await until(() => starts().length === 2);
  expect(starts()).toEqual(["hello", "salam"]);
  child.kill("SIGTERM");
  expect(await child.exited).toBe(143);
}, 40_000);
