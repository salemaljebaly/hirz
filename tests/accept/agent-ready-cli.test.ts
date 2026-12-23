import { afterAll, beforeAll, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type AnyContract, contract } from "@hirz/contracts";
import { commands } from "../../apps/cli/src/main";
import { type CommandLine, signedIn } from "../support/cli";
import { owner, type TestServer, testServer } from "../support/server";

const canary = "planted-canary-5b1f";
let server: TestServer;
let cli: CommandLine & { token: string; project: { slug: string } };
beforeAll(async () => {
  server = await testServer();
  const boss = await owner(server);
  cli = await signedIn(server, boss);
  await boss.call(contract.dynamic.create, {
    project: cli.project.slug,
    body: { name: "code", kind: "totp", environment: "dev", settings: { seed: "JBSWY3DPEHPK3PXP" } },
  });
  await boss.call(contract.bundles.create, { project: cli.project.slug, body: { name: "helper", services: [] } });
  await cli.json(["set", `API_KEY=${canary}`, `URL=https://\${API_KEY}@example.com`]);
  await cli.json(["set", `API_KEY=${canary}-2`]);
  writeFileSync(
    join(cli.folder, "agent.yaml"),
    "files: [{ to: made.env, project: shop, environment: dev, run: 'true' }]",
  );
  writeFileSync(join(cli.folder, ".env"), `API_KEY=${canary}-3\nNEW=${canary}-4\n`);
}, 60_000);
afterAll(() => server.stop());

/** One way to use each command. A new command without a line here fails the test below. */
const uses: Record<string, string[]> = {
  login: ["login", "--token-stdin"],
  whoami: ["whoami"],
  projects: ["projects"],
  link: ["link", "shop"],
  list: ["list", "--recursive"],
  get: ["get", "API_KEY"],
  set: ["set", "OTHER=1"],
  delete: ["delete", "OTHER"],
  import: ["import", ".env"],
  mobile: ["mobile", "new", "--owner", "Shop"],
  migrate: ["migrate", ".env", "--name", "Moved"],
  history: ["history"],
  sign: ["sign", "list"],
  scan: ["scan", "agent.yaml"],
  rollback: ["rollback", "1"],
  types: ["types"],
  call: ["call", "secrets.commits", "environment=dev"],
  agent: ["agent", "agent.yaml", "--once"],
  run: ["run", "--", process.execPath, "-e", "console.log('{}')"],
  lease: ["lease", "code", "--", process.execPath, "-e", "console.log('{}')"],
  export: ["export", "--reveal"],
  with: ["with", "helper", "--", process.execPath, "-e", "console.log('{}')"],
  start: ["start", "helper", "--reveal"],
  sessions: ["sessions"],
  connect: ["connect"],
  stop: ["stop", "--all"],
  key: ["key", "list"],
  cert: ["cert", "list"],
  logout: ["logout"],
};
test("every command answers with JSON, and no value shows unless it is asked for", async () => {
  // These run until somebody stops them, or inside a session. Their own tests start them.
  const lasting = ["gateway", "relay", "proxy", "inside"];
  expect([...Object.keys(uses), ...lasting].sort()).toEqual(commands.map((c) => c.name).sort());
  for (const [name, args] of Object.entries(uses)) {
    const at = args.indexOf("--");
    const all = at < 0 ? [...args, "--json"] : [...args.slice(0, at), "--json", ...args.slice(at)];
    const answer = await cli.run(all, name === "login" ? cli.token : "");
    // Notes are JSON too, one in each line, and never in the way of the answer.
    const problems = answer.problems.split("\n").filter((line) => line && !JSON.parse(line).note);
    expect({ name, code: answer.code, problems }).toEqual({ name, code: 0, problems: [] });
    JSON.parse(answer.out);
    if (!args.includes("--reveal")) expect(answer.out).not.toContain(canary);
    expect(answer.out).not.toContain(cli.token);
  }
  await cli.run(["login", "--token-stdin"], cli.token);
}, 60_000);
test("every route that returns secrets covers them, and --reveal uncovers", async () => {
  const own = await signedIn(server, await owner(server, "Second"));
  await own.json(["set", `API_KEY=${canary}`]);
  const [commit] = await own.json(["history"]);
  const reads = [
    ["secrets.get", "name=API_KEY", "environment=dev"],
    ["secrets.versions", "name=API_KEY", "environment=dev"],
    ["secrets.commit", `commit=${commit.id}`],
    ["secrets.list", "environment=dev"],
  ];
  for (const [route, ...fields] of reads) {
    const covered = await own.run(["call", route!, ...fields, "--json"]);
    expect({ route, code: covered.code, problems: covered.problems }).toEqual({ route, code: 0, problems: "" });
    expect(covered.out).not.toContain(canary);
    expect((await own.run(["call", route!, ...fields, "--reveal", "--json"])).out).toContain(canary);
  }
  // A link that lets somebody in is a secret too.
  const invite = ["call", "organizations.invite", "--body", '{"email":"new@example.com","role":"member"}', "--json"];
  expect((await own.run(invite)).out).not.toContain("/invitation#");
  expect((await own.run([...invite, "--reveal"])).out).toContain("/invitation#");
  // And a program cannot make itself more tokens.
  expect((await own.run(["call", "tokens.create", "--body", '{"name":"CI","days":1}'])).code).toBe(4);
  // A field goes where the route wants it, and what is not text is read as JSON.
  const made = await own.json(["call", "projects.create", "name=42"]);
  expect(made).toMatchObject({ name: "42" });
  const changed = await own.json([
    "call",
    "projects.update",
    "project=42",
    "deletionProtected=true",
    "keepVersions=20",
  ]);
  expect(changed).toMatchObject({ deletionProtected: true, keepVersions: 20 });
  // A script takes one field.
  expect(
    (await own.run(["call", "secrets.get", "name=API_KEY", "environment=dev", "--reveal", "--get", "value"])).out,
  ).toBe(`${canary}\n`);
}, 20_000);
test("problems are JSON on standard error, with a code that does not change", async () => {
  const own = await signedIn(server, await owner(server, "Third"));
  const answer = await own.run(["get", "NOTHING", "--json"]);
  expect(answer.out).toBe("");
  expect(JSON.parse(answer.problems)).toMatchObject({ error: { code: "not_found" } });
  const wrong = JSON.parse((await own.run(["call", "projects.create", "--body", "{}", "--json"])).problems);
  expect(wrong.error.details.problems[0].field).toBe("body.name");
  expect((await own.run(["export"])).problems).toContain("--reveal");
});
test("an agent can discover the whole API", async () => {
  const listed = await cli.json(["call"]);
  const all = Object.entries(contract as AnyContract).flatMap(([group, routes]) =>
    Object.keys(routes).map((r) => `${group}.${r}`),
  );
  expect(listed.map((r: { id: string }) => r.id).sort()).toEqual(all.sort());
  const about = await cli.json(["call", "projects.create", "--about"]);
  expect(about.body.required).toContain("name");
});
