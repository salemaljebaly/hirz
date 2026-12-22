import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { type CommandLine, signedIn, until } from "../support/cli";
import { owner, type TestServer, testServer } from "../support/server";

let server: TestServer;
let cli: CommandLine & { token: string };
let boss: Awaited<ReturnType<typeof owner>>;
beforeAll(async () => {
  server = await testServer();
  boss = await owner(server);
  cli = await signedIn(server, boss);
  await cli.json(["set", "PASSWORD=one", "HOST=db.example", "BIG=x"]);
}, 30_000);
afterAll(() => server.stop());

const at = (name: string) => join(cli.folder, name);
const mode = (name: string) => (statSync(at(name)).mode & 0o7777).toString(8);
const config = (files: object[], more: object = {}) =>
  writeFileSync(
    at("agent.yaml"),
    JSON.stringify({ files: files.map((file) => ({ project: "shop", environment: "dev", ...file })), ...more }),
  );
const once = (...more: string[]) => cli.run(["agent", "agent.yaml", "--once", ...more]);
/** The agent as a service, with everything it said. */
async function running(work: (said: () => string, child: ReturnType<typeof cli.start>) => Promise<void>) {
  const child = cli.start(["agent", "agent.yaml"]);
  let text = "";
  const reading = (async () => {
    for await (const part of child.stderr) text += new TextDecoder().decode(part);
  })();
  try {
    await work(() => text, child);
  } finally {
    child.kill("SIGTERM");
    await child.exited;
    await reading;
  }
  return { text, code: child.exitCode };
}

test("a file is replaced whole, never half written, with the mode that was asked for", async () => {
  // Large enough that a file written in place would be seen half done.
  const lines = 40_000;
  const template = `${"# filler {{ BIG }}\n".repeat(lines)}LAST={{ BIG }}\n`;
  config([
    { to: "big.conf", mode: "0640", template },
    { to: "app.env", mode: "0600" },
  ]);
  const open = process.umask(0);
  await running(async () => {
    await until(() => existsSync(at("big.conf")) && existsSync(at("app.env")));
    expect([mode("big.conf"), mode("app.env")]).toEqual(["640", "600"]);
    const seen = new Set<string>();
    let reading = true;
    const reader = (async () => {
      while (reading) {
        const text = readFileSync(at("big.conf"), "utf8");
        const letters = new Set(text.match(/[a-z]$/gm));
        expect([letters.size, text.length]).toEqual([1, template.length - (lines + 1) * ("{{ BIG }}".length - 1)]);
        expect(["640", "600"]).toContain(mode("big.conf"));
        seen.add([...letters][0]!);
        await Bun.sleep(1);
      }
    })();
    for (const letter of "abcdefgh") {
      await cli.json(["set", `BIG=${letter}`]);
      await until(() => readFileSync(at("big.conf"), "utf8").endsWith(`LAST=${letter}\n`));
    }
    reading = false;
    await reader;
    expect(seen.size).toBeGreaterThan(4);
  });
  process.umask(open);
  // Nothing half done is left lying around, and a mode that somebody changed is put right.
  expect(readdirSync(cli.folder).filter((name) => /^\.(big|app)/.test(name))).toEqual([]);
  chmodSync(at("app.env"), 0o666);
  expect((await once()).code).toBe(0);
  expect(mode("app.env")).toBe("600");
}, 60_000);

test("a change is there in a moment, and the program after it runs once for each, without the token", async () => {
  config([
    {
      to: "db.conf",
      template: "password={{ PASSWORD }}\n",
      run: 'echo "$(cat $HIRZ_FILE) $HIRZ_TOKEN" >> runs.txt',
    },
    { to: "same.conf", template: "host={{ HOST }}\n", run: "echo again >> same.txt" },
  ]);
  const runs = () => (existsSync(at("runs.txt")) ? readFileSync(at("runs.txt"), "utf8").split("\n").slice(0, -1) : []);
  const { code, text } = await running(async (said) => {
    await until(() => runs().length === 1 && said().includes("same.conf is new"));
    const started = Date.now();
    await cli.json(["set", "PASSWORD=two"]);
    await until(() => runs().length === 2);
    expect(Date.now() - started).toBeLessThan(4000);
  });
  expect(code).toBe(0);
  expect(runs()).toEqual(["password=one ", "password=two "]);
  expect(readFileSync(at("same.txt"), "utf8")).toBe("again\n");
  expect(text).not.toContain("two");
  // The same again changes nothing and runs nothing.
  expect((await once()).problems).toBe("");
  expect(runs()).toHaveLength(2);
}, 30_000);

test("a program that failed is run again, also after the agent itself was stopped in between", async () => {
  config([
    { to: "retry.conf", template: "{{ PASSWORD }}", run: ["sh", "-c", "test -e allowed && echo ok >> retry.txt"] },
  ]);
  const first = await once();
  expect(first.code).toBe(1);
  expect(readFileSync(at("retry.conf"), "utf8")).toBe("two");
  writeFileSync(at("allowed"), "");
  expect((await once()).code).toBe(0);
  expect((await once()).code).toBe(0);
  expect(readFileSync(at("retry.txt"), "utf8")).toBe("ok\n");
});

test("what cannot be made leaves the old file, and a link stays a link", async () => {
  writeFileSync(at("real.conf"), "from before");
  symlinkSync(at("real.conf"), at("link.conf"));
  config([
    { to: "link.conf", template: "{{ PASSWORD }}" },
    { to: "broken.conf", template: "{{ NOT_THERE }}" },
  ]);
  writeFileSync(at("broken.conf"), "still good");
  const answer = await once();
  expect(answer.code).toBe(1);
  expect(answer.problems).toContain("there is no secret NOT_THERE");
  expect(readFileSync(at("broken.conf"), "utf8")).toBe("still good");
  expect(readFileSync(at("real.conf"), "utf8")).toBe("two");
  config([{ to: "x", mode: 600 }]);
  expect(await once()).toMatchObject({ code: 2, problems: expect.stringContaining("quotes") });
  config([{ to: "x", template: "{{ A | loud }}" }]);
  expect((await once()).problems).toContain("there is no filter loud");
});

test("a machine signs itself in, and when its access ends the files stay and nobody waits forever", async () => {
  const machine = await boss.call(contract.machines.create, { body: { name: "web-1" } });
  await boss.call(contract.machines.setMethod, { machine: machine.id, kind: "universal", body: {} });
  const { clientId, clientSecret } = await boss.call(contract.machines.createClientSecret, {
    machine: machine.id,
    body: {},
  });
  const grant = { principal: { kind: "machine" as const, id: machine.id }, role: "viewer" };
  await boss.call(contract.projects.grant, { project: "shop", body: grant });
  config([{ to: "machine.env", format: "json" }]);
  const as = (more = {}) =>
    cli.run(["agent", "agent.yaml", "--once"], "", {
      HIRZ_CLIENT_ID: clientId,
      HIRZ_CLIENT_SECRET: clientSecret,
      HOME: join(cli.folder, "machine-home"),
      ...more,
    });
  expect(await as()).toMatchObject({ code: 0 });
  expect(JSON.parse(readFileSync(at("machine.env"), "utf8"))).toMatchObject({ PASSWORD: "two" });
  await boss.call(contract.machines.cutOff, { machine: machine.id });
  expect((await as()).code).toBe(3);
  expect(JSON.parse(readFileSync(at("machine.env"), "utf8"))).toMatchObject({ PASSWORD: "two" });
}, 20_000);
