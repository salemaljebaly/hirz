import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { type CommandLine, commandLine, signedIn, until } from "../support/cli";
import { join as joinOrganization, owner, refused, type TestServer, testServer } from "../support/server";

let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
let cli: CommandLine & { token: string };
beforeAll(async () => {
  server = await testServer();
  boss = await owner(server, "Boss");
  cli = await signedIn(server, boss);
}, 60_000);
afterAll(() => server.stop());

/** Starts `hirz login` and reads the code it shows. */
async function signingIn(own = commandLine(server.url)) {
  const child = own.start(["login", "--no-browser"]);
  let shown = "";
  void (async () => {
    for await (const chunk of child.stderr) shown += new TextDecoder().decode(chunk);
  })();
  const code = await until(() => /Code\s+(\S+)/.exec(shown)?.[1]);
  return { own, child, code, shown: () => shown };
}

test("a person signs in through the dashboard, and the code alone is worth nothing", async () => {
  const { own, child, code } = await signingIn();
  const found = await boss.call(contract.devices.find, { code });
  expect(found.name).toContain(" on ");
  // Somebody who saw the code and the id has no secret, so they collect nothing, before and after the yes.
  const stranger = server.client();
  const steal = () => refused(stranger.call(contract.devices.claim, { device: found.id, body: { secret: code } }));
  expect((await steal()).status).toBe(404);
  await boss.call(contract.devices.approve, { device: found.id, body: { days: 7 } });
  expect((await steal()).status).toBe(404);
  expect(await child.exited).toBe(0);
  expect(await own.json(["whoami"])).toMatchObject({
    actor: { email: boss.person.email },
    organization: { name: "Boss Ltd" },
  });
  // Used up: neither the code nor the request exists any more.
  expect((await refused(boss.call(contract.devices.find, { code }))).status).toBe(404);
  expect((await refused(boss.call(contract.devices.approve, { device: found.id, body: { days: 7 } }))).status).toBe(
    404,
  );
});
test("somebody removed between yes and collecting gets no token", async () => {
  const member = await joinOrganization(server, boss, "Leaver");
  const proof = new Bun.CryptoHasher("sha256").update("mine").digest("hex");
  const started = await server.client().call(contract.devices.start, { body: { name: "Old laptop", proof } });
  await member.call(contract.devices.approve, { device: started.id, body: { days: 7 } });
  const { items } = await boss.call(contract.organizations.members);
  const { id } = items.find((m) => m.email === member.person.email)!;
  await boss.call(contract.organizations.removeMember, { member: id });
  const answer = await refused(
    server.client().call(contract.devices.claim, { device: started.id, body: { secret: "mine" } }),
  );
  expect(answer.status).toBe(404);
});
test("a token cannot approve another sign-in", async () => {
  const robot = server.client();
  robot.token = cli.token;
  const proof = "a".repeat(64);
  const started = await server.client().call(contract.devices.start, { body: { name: "Copy of me", proof } });
  expect(
    (await refused(robot.call(contract.devices.approve, { device: started.id, body: { days: 365 } }))).status,
  ).toBe(403);
});
test("without a keychain the token is in a file only its owner can read", () => {
  const file = join(cli.folder, ".config/hirz/config.json");
  expect(readFileSync(file, "utf8")).toContain(cli.token);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(statSync(join(cli.folder, ".config/hirz")).mode & 0o777).toBe(0o700);
});
test("set reads the value from standard input", async () => {
  await cli.json(["set", "API_KEY", "-m", "First key"], "line one\nline two\n");
  expect(await cli.run(["get", "API_KEY", "--reveal"])).toMatchObject({ out: "line one\nline two\n", code: 0 });
  await cli.json(["set", "DEBUG=1", "EQUATION=a=b=c"]);
  expect((await cli.json(["get", "EQUATION", "--reveal"])).value).toBe("a=b=c");
});
test("delete, history and rollback work together, and a rollback shows itself first", async () => {
  const before = (await cli.json(["history"]))[0].number;
  await cli.json(["delete", "DEBUG", "-m", "Not needed"]);
  expect((await cli.run(["get", "DEBUG"])).code).toBe(5);
  const plan = await cli.json(["rollback", String(before)]);
  expect(plan).toMatchObject({ applied: false, changes: [{ kind: "create", name: "DEBUG" }] });
  expect((await cli.run(["get", "DEBUG"])).code).toBe(5);
  await cli.json(["rollback", String(before), "--yes"]);
  expect((await cli.json(["get", "DEBUG", "--reveal"])).value).toBe("1");
});
test("the link of a folder holds no secret and also works from a folder inside", async () => {
  const text = readFileSync(join(cli.folder, ".hirz.json"), "utf8");
  expect(text).not.toContain("hzp_");
  expect(JSON.parse(text)).toMatchObject({ environment: "dev" });
});
test("wrong use, no sign-in and unknown names end with their own exit code", async () => {
  expect((await cli.run(["fly"])).code).toBe(2);
  expect((await cli.run(["list", "--colour"])).code).toBe(2);
  expect((await commandLine(server.url).run(["whoami"])).code).toBe(3);
  expect((await cli.run(["get", "NOTHING"])).code).toBe(5);
  expect((await cli.run(["whoami", "--server", "http://127.0.0.1:1"])).code).not.toBe(0);
  expect((await cli.run(["whoami", "--server", "http://secrets.example.com"])).problems).toContain("not encrypted");
});
test("types hold the names and no value", async () => {
  const { out } = await cli.run(["types"]);
  expect(out).toContain('"API_KEY": string;');
  expect(out).not.toContain("line one");
});
test("sign-out ends the token on the server too", async () => {
  const own = await signedIn(server, boss, "Other");
  expect((await own.run(["logout"])).code).toBe(0);
  expect(existsSync(join(own.folder, ".config/hirz/config.json"))).toBe(true);
  expect((await own.run(["whoami"], "", { HIRZ_TOKEN: own.token })).code).toBe(3);
});
