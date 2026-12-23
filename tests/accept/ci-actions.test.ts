import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { $ } from "bun";
import { parse, parseAllDocuments } from "yaml";
import { network } from "../support/clouds";
import { runGuide, samples } from "../support/guide";
import { program } from "../support/programs";
import { scratch } from "../support/scratch";
import { owner, type TestServer, testServer } from "../support/server";
import { signer } from "../support/tokens";

const root = join(import.meta.dir, "../..");
const issuers = {
  github: "https://token.actions.githubusercontent.com",
  gitlab: "https://gitlab.com",
  bitbucket: "https://api.bitbucket.org/2.0/workspaces/shop/pipelines-config/identity/oidc",
  jenkins: "https://jenkins.example/oidc",
};
type Platform = keyof typeof issuers;
const values = {
  PASSWORD: `p"ss w%rd-${crypto.randomUUID()}`,
  KEY: `-----BEGIN KEY-----\n${crypto.randomUUID()}\n${crypto.randomUUID()}\n-----END KEY-----\n`,
  DEBUG: "true",
  NODE_OPTIONS: "--title=changed",
  EMPTY: "",
};

let server: TestServer;
let machine: string;
let project: string;
const keys: Partial<Record<Platform, Awaited<ReturnType<typeof signer>>>> = {};
/** GitHub's place where a job asks for its token, and a place to download our program from. */
let platform: ReturnType<typeof Bun.serve>;
const downloads = scratch("hirz-downloads");
const token = (from: Platform, sub = "main") => keys[from]!.sign({ iss: issuers[from], aud: server.url, sub });

beforeAll(async () => {
  const answers: Parameters<typeof network>[0] = {};
  for (const [name, issuer] of Object.entries(issuers) as [Platform, string][]) {
    const key = await signer();
    keys[name] = key;
    answers[new URL(issuer).host] = ({ url }) =>
      Response.json(url.endsWith("/keys") ? key.jwks : { issuer, jwks_uri: `${issuer}/keys` });
  }
  const built = $`bun build --compile --minify --external cpu-features --external '*.node' --outfile ${join(downloads, "hirz-linux-x64")} apps/cli/src/main.ts`;
  [server] = await Promise.all([
    testServer({ HIRZ_ALLOW_PRIVATE_TARGETS: "true" }, { send: network(answers) }),
    built.cwd(root).quiet(),
  ]);
  const sums = await $`sha256sum hirz-linux-x64`.cwd(downloads).text();
  writeFileSync(join(downloads, "SHA256SUMS"), sums);
  platform = Bun.serve({
    port: 0,
    async fetch(request) {
      const { pathname, searchParams } = new URL(request.url);
      if (pathname !== "/token") return new Response(Bun.file(join(downloads, pathname)));
      if (request.headers.get("authorization") !== "Bearer of-the-job") return new Response("", { status: 401 });
      expect(searchParams.get("audience")).toBe(server.url);
      return Response.json({ value: await token("github") });
    },
  });
  const boss = await owner(server);
  project = (await boss.call(contract.projects.create, { body: { name: "Shop" } })).slug;
  machine = (await boss.call(contract.machines.create, { body: { name: "Pipelines" } })).id;
  await boss.call(contract.projects.grant, {
    project,
    body: { principal: { kind: "machine", id: machine }, role: "viewer" },
  });
  await boss.call(contract.secrets.write, {
    project,
    body: { environment: "dev", secrets: Object.entries(values).map(([name, value]) => ({ name, value })) },
  });
  laptop = (await boss.call(contract.tokens.create, { body: { name: "Laptop", days: 1 } })).token;
  trust = (from) =>
    boss.call(contract.machines.setMethod, {
      machine,
      kind: "oidc",
      body: { settings: { issuer: issuers[from], audiences: [server.url], subjects: ["main"] } },
    });
}, 90_000);
let laptop = "";
let trust: (from: Platform) => Promise<unknown>;
afterAll(async () => {
  await platform.stop(true);
  await server.stop();
});

/** Nothing that must stay hidden, in no line of a log. */
const hides = (log: string) => {
  const lines = values.KEY.split("\n").slice(1, 3);
  for (const text of [values.PASSWORD, ...lines, btoa(values.PASSWORD)]) expect(log).not.toContain(text);
};

const checkout = { uses: "actions/checkout@v6" };
/** A real runner that executes the workflow on this machine. */
async function workflow(steps: object[]) {
  const folder = scratch("hirz-act");
  cpSync(join(root, "ci/github"), join(folder, "hirz"), {
    recursive: true,
    filter: (path) => !path.includes("node_modules"),
  });
  mkdirSync(join(folder, ".github/workflows"), { recursive: true });
  const job = { "runs-on": "ubuntu-latest", permissions: { "id-token": "write" }, steps: [checkout, ...steps] };
  writeFileSync(join(folder, ".github/workflows/it.yml"), JSON.stringify({ on: "push", jobs: { it: job } }));
  await $`git init -q -b main && git add -A && git -c user.name=t -c user.email=t@example.com commit -qm start`
    .cwd(folder)
    .env({ PATH: process.env.PATH!, HOME: folder, GIT_CONFIG_GLOBAL: "/dev/null" });
  const act = join(await program("act"), "act");
  const url = `http://localhost:${platform.port}/token?api-version=1`;
  const given = [
    "--env",
    `OUT=${folder}`,
    "--env",
    `ACTIONS_ID_TOKEN_REQUEST_URL=${url}`,
    "--env",
    "ACTIONS_ID_TOKEN_REQUEST_TOKEN=of-the-job",
  ];
  const child = Bun.spawn([act, "push", "-P", "ubuntu-latest=-self-hosted", ...given], {
    cwd: folder,
    env: { PATH: process.env.PATH!, HOME: folder, XDG_CACHE_HOME: join(folder, ".cache") },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, problems, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { log: out + problems, code, folder };
}
test("the workflow in the guide, with the names of this server in it", async () => {
  await trust("github");
  const [text] = samples("docs/ci.md", "yaml");
  const guide = parse(
    text!
      .replace("https://hirz.example.com", server.url)
      .replace("0198c6a2-0000-7000-8000-000000000000", machine)
      .replace("environment: prod", "environment: dev")
      .replace("DB_URL,API_KEY", "PASSWORD,KEY")
      .replace("./ci/github", "./hirz")
      .replace("./deploy.sh", `echo "it is $PASSWORD"`),
  );
  expect(guide.permissions).toMatchObject({ "id-token": "write" });
  const { log, code } = await workflow(guide.steps.filter(({ uses }: { uses?: string }) => uses !== checkout.uses));
  expect({ code, log: code ? log : "" }).toEqual({ code: 0, log: "" });
  expect(log).toContain("it is ***");
  hides(log);
}, 60_000);

test("the workflow for a mobile app builds with the token of the job", async () => {
  await trust("github");
  const [text] = samples("docs/mobile.md", "yaml");
  const guide = parse(
    text!
      .replace("https://hirz.example.com", server.url)
      .replace("0198c6a2-0000-7000-8000-000000000000", machine)
      .replace("--environment prod", "--environment dev")
      .replace('"$HIRZ_URL/install.sh"', installer)
      .replace("flutter build appbundle", `sh -c 'echo "it is $PASSWORD"'`),
  );
  expect(guide.permissions).toMatchObject({ "id-token": "write" });
  const steps = guide.steps.filter(({ uses }: { uses?: string }) => uses !== checkout.uses);
  const env = { ...guide.env, HIRZ_DOWNLOADS: `http://localhost:${platform.port}` };
  const { log, code } = await workflow(steps.map((one: object) => ({ ...one, env })));
  expect({ code, log: code ? log : "" }).toEqual({ code: 0, log: "" });
  expect(log).toContain("it is ***");
}, 60_000);

test("the commands in the guide, for any other platform", async () => {
  await trust("jenkins");
  await runGuide("docs/ci.md", {
    replace: {
      "https://hirz.example.com": server.url,
      "<id>": machine,
      "<token of the job>": await token("jenkins"),
      '"$HIRZ_URL/install.sh"': installer,
      "--environment prod --need DB_URL -- ./deploy.sh": `--environment dev --need PASSWORD -- ${show}`,
    },
    env: { HIRZ_URL: server.url, HIRZ_TOKEN: laptop, HIRZ_DOWNLOADS: `http://localhost:${platform.port}`, CI: "true" },
  }).then((steps) => proves({ log: steps.at(-1)!.said, code: 0 }));
}, 60_000);

const step = (more: object = {}) => ({
  uses: "./hirz",
  id: "hirz",
  with: { url: server.url, machine, project, environment: "dev", ...more },
});

test("The value is masked in the log, and the step fails when a key is missing", async () => {
  await trust("github");
  const good = await workflow([
    step({ need: "PASSWORD, KEY" }),
    // The program really gets it, and the log does not.
    { run: 'echo "it is $PASSWORD"; printf %s "$KEY" | sha256sum; echo "$KEY"; echo "options=$NODE_OPTIONS"' },
    { run: 'printf %s "$PASSWORD" | base64 -w0' },
  ]);
  expect({ code: good.code, log: good.code ? good.log : "" }).toEqual({ code: 0, log: "" });
  expect(good.log).toContain("it is ***");
  // `run` cuts nothing off: every byte of the key arrived.
  expect(good.log).toContain(new Bun.CryptoHasher("sha256").update(values.KEY).digest("hex"));
  expect(good.log).toContain("Left out NODE_OPTIONS");
  expect(good.log).toContain("options=\n");
  expect(good.log).toContain("Too short or too common to hide in the log: DEBUG");
  hides(good.log);

  const bad = await workflow([step({ need: "PASSWORD,GONE,EMPTY" }), { run: "echo must not run" }]);
  expect(bad.code).toBe(1);
  expect(bad.log).toContain("Missing or empty in shop, dev: GONE, EMPTY.");
  expect(bad.log).not.toContain("must not run\n");
  hides(bad.log);
}, 60_000);

test("only the chosen names go to the outputs or a file", async () => {
  const { code, log, folder } = await workflow([
    step({ only: "PASSWORD", as: "outputs" }),
    { run: 'test -z "$PASSWORD" && printf %s "$IT" > $OUT/it.txt', env: { IT: "${{ steps.hirz.outputs.PASSWORD }}" } },
    { ...step({ only: "PASSWORD,DEBUG", as: "file", file: "config/app.json" }), id: "file" },
    { run: "cp config/app.json $OUT/" },
  ]);
  expect({ code, log: code ? log : "" }).toEqual({ code: 0, log: "" });
  expect(readFileSync(join(folder, "it.txt"), "utf8")).toBe(values.PASSWORD);
  expect(JSON.parse(readFileSync(join(folder, "app.json"), "utf8"))).toEqual({
    PASSWORD: values.PASSWORD,
    DEBUG: "true",
  });
}, 30_000);

test("the file that GitHub runs is the one that these sources make", async () => {
  const check = await $`bun tools/contract.ts --check`.cwd(root).quiet().nothrow();
  expect(check.stderr.toString()).toBe("");
}, 30_000);

/** Runs the lines of a pipeline as its runner does: one shell, which ends at the first failure. */
async function lines(script: string[], env: Record<string, string>) {
  const home = scratch("hirz-job");
  const all = {
    PATH: "/usr/bin:/bin",
    HOME: home,
    CI: "true",
    HIRZ_DOWNLOADS: `http://localhost:${platform.port}`,
    ...env,
  };
  const child = Bun.spawn(["bash", "-e", "-o", "pipefail", "-c", script.join("\n")], {
    cwd: home,
    env: all,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, problems, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { log: out + problems, code };
}
const show = `sh -c 'echo "it is $PASSWORD"; echo "$KEY" >&2; test -z "$HIRZ_ID_TOKEN" && echo no token here'`;
const installer = `file://${join(root, "apps/web/public/install.sh")}`;
const proves = ({ log, code }: { log: string; code: number }) => {
  expect({ code, log: code ? log : "" }).toEqual({ code: 0, log: "" });
  expect(log).toContain("it is ***");
  expect(log).toContain("no token here");
  hides(log);
};

test("GitLab: a job that extends the template", async () => {
  await trust("gitlab");
  const text = readFileSync(join(root, "ci/gitlab/template.yml"), "utf8");
  const [head, body] = parseAllDocuments(text);
  const inputs: Record<string, string> = { url: server.url, machine, project, environment: "dev", install: installer };
  const { spec } = head!.toJS();
  for (const [name, { default: given }] of Object.entries(spec.inputs) as [string, any][]) inputs[name] ??= given;
  const filled = String(body).replaceAll(/\$\[\[ inputs\.(\w+) \]\]/g, (_, name) => inputs[name]!);
  const job = parse(filled)[".hirz"];
  expect(job.id_tokens.HIRZ_ID_TOKEN.aud).toBe(server.url);
  const env = { ...job.variables, HIRZ_ID_TOKEN: await token("gitlab") };
  proves(await lines([...job.before_script, `hirz run --need PASSWORD -- ${show}`], env));
  const bad = await lines([...job.before_script, "hirz run --need GONE -- echo must not run", "echo after"], env);
  expect(bad.code).toBe(5);
  expect(bad.log).toContain("Missing or empty in shop: GONE");
  expect(bad.log).not.toMatch(/must not run|after/);
}, 40_000);

test("Bitbucket: the step that the example shows", async () => {
  await trust("bitbucket");
  const file = parse(readFileSync(join(root, "ci/bitbucket/bitbucket-pipelines.yml"), "utf8"));
  const [{ step }] = file.pipelines.branches.main;
  expect(step.oidc).toBe(true);
  const script = (step.script as string[]).map((line) =>
    line
      .replace("https://hirz.example.com", server.url)
      .replace("<id>", machine)
      .replace("=prod", "=dev")
      .replace("$HIRZ_URL/install.sh", installer)
      .replace("DB_URL,API_KEY -- ./deploy.sh", `PASSWORD -- ${show}`),
  );
  proves(await lines(script, { BITBUCKET_STEP_OIDC_TOKEN: await token("bitbucket") }));
}, 30_000);

test("Jenkins: the command of the shared step", async () => {
  await trust("jenkins");
  const source = readFileSync(join(root, "ci/jenkins/vars/hirzRun.groovy"), "utf8");
  const script = source.match(/sh '''([\s\S]+?)'''/)![1]!.replace("$HIRZ_URL/install.sh", installer);
  const env = {
    HIRZ_URL: server.url,
    HIRZ_SIGN_IN: "oidc",
    HIRZ_MACHINE: machine,
    HIRZ_PROJECT: project,
    HIRZ_ENVIRONMENT: "dev",
    HIRZ_ID_TOKEN: await token("jenkins"),
    HIRZ_SCRIPT: 'echo "it is $PASSWORD"; echo no token here$HIRZ_ID_TOKEN',
  };
  proves(await lines([script], { ...env, HIRZ_NEED: "PASSWORD" }));
  expect((await lines([script], { ...env, HIRZ_NEED: "GONE" })).code).toBe(5);
  // Another branch gets nothing.
  expect((await lines([script], { ...env, HIRZ_ID_TOKEN: await token("jenkins", "other") })).code).toBe(3);
}, 30_000);

test("the installer takes only the file that was published", async () => {
  const env = (from: string) => ({ HIRZ_DOWNLOADS: from });
  const command = [`sh ${installer.slice(7)}`];
  const other = scratch("hirz-other");
  cpSync(join(downloads, "SHA256SUMS"), join(other, "SHA256SUMS"));
  writeFileSync(join(other, "hirz-linux-x64"), "#!/bin/sh\necho somebody else\n");
  const answer = await lines(command, env(`file://${other}`));
  expect(answer.code).toBe(1);
  expect(answer.log).toContain("not the file that was published");
  expect((await lines([...command, "$HOME/.hirz/bin/hirz --version"], env(`file://${downloads}`))).code).toBe(0);
}, 20_000);
