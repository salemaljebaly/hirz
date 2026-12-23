import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { $ } from "bun";
import { until } from "../support/cli";
import { runGuide } from "../support/guide";
import { desktop } from "../support/office";
import { scratch } from "../support/scratch";
import { Client, refused } from "../support/server";

const root = join(import.meta.dir, "../..");
const folder = scratch("hirz-host");
const backups = join(folder, "backups");
const port = 20_000 + Math.floor(Math.random() * 20_000);
const project = `hirz-test-${port}`;
const env = { ...process.env, HIRZ_WEB_PORT: String(port), HIRZ_BACKUPS: backups, COMPOSE_PROGRESS: "quiet" };

// A machine that reaches the internet through a proxy needs it while the images are built.
const proxy = process.env.HTTPS_PROXY;
const build = proxy ? { build: { network: "host", args: { HTTPS_PROXY: proxy } } } : {};
const api = { ...build, environment: { HIRZ_ALLOW_PRIVATE_TARGETS: "true" } };
writeFileSync(
  join(folder, "here.json"),
  JSON.stringify({ services: { api, worker: build, web: build, proxy: build } }),
);
const files = ["-f", join(root, "compose.yaml"), "-f", join(folder, "here.json")];
if (process.env.NODE_EXTRA_CA_CERTS) Object.assign(env, { HIRZ_BUILD_CA: process.env.NODE_EXTRA_CA_CERTS });
mkdirSync(backups);
writeFileSync(join(folder, ".env"), "");
/** One part of the guide, on the installation of this test and with images made from these sources. */
const follow = async (
  part: string,
  replace: Record<string, string> = {},
  more: Record<string, string> = {},
  page = "docs/self-hosting.md",
) => {
  const steps = await runGuide(page, {
    part,
    folder,
    replace,
    env: {
      ...(env as Record<string, string>),
      COMPOSE_PROJECT_NAME: project,
      COMPOSE_ENV_FILES: join(folder, ".env"),
      COMPOSE_FILE: files.filter((one) => one !== "-f").join(":"),
      ...more,
    },
  });
  return steps.map(({ said }) => said).join("\n");
};
const compose = (...args: string[]) => $`docker compose -p ${project} ${files} ${args}`.env(env).quiet();
const tools = (...args: string[]) => compose("run", "--rm", "-T", "tools", ...args).text();
afterAll(async () => void (await compose("--profile", "*", "down", "-v").nothrow()), 60_000);

const url = `http://localhost:${port}`;
const place = { environment: "dev" };
const read = (client: Client) =>
  client.call(contract.secrets.get, { project: "shop", name: "KEY", query: { ...place, reveal: true } });

test("one command brings a fresh machine to the first sign-in page; a backup survives a wipe", async () => {
  await compose("build");
  const started = Date.now();
  await follow("1. Start a server", { "https://github.com/salemaljebaly/hirz": `${root} hirz` }, {}, "docs/README.md");
  await follow("");
  const page = await fetch(`${url}/sign-up`);
  expect(page.status).toBe(200);
  expect(await page.text()).toContain("password");
  expect(Date.now() - started).toBeLessThan(5 * 60_000);

  const boss = new Client(url, url);
  const { email, password } = await boss.signUp("Boss");
  const other = await new Client(url, url).signUp("Before");
  const people = { "you@example.com": other.email, "old@example.com": other.email };
  expect(await follow("Who runs the server", people)).toContain(email);
  await boss.call(contract.organizations.create, { body: { name: "Home" } });
  await boss.call(contract.projects.create, { body: { name: "Shop" } });
  await boss.call(contract.secrets.write, {
    project: "shop",
    body: { ...place, secrets: [{ name: "KEY", value: "survives everything" }] },
  });
  expect((await read(boss)).value).toBe("survives everything");

  // The address in the audit log is the real one, whatever the caller claims to be.
  await boss.fetch("/v1/projects", { headers: { "x-forwarded-for": "1.2.3.4" } });
  const seen = await compose(
    "exec",
    "-T",
    "database",
    "psql",
    "-U",
    "hirz",
    "-XAt",
    "-c",
    "select distinct ip from audit_events",
  ).text();
  expect(seen.trim()).not.toBe("");
  for (const claimed of ["1.2.3.4", boss.address]) expect(seen).not.toContain(claimed);

  // Nothing but the dashboard is open, and the parts run without rights they do not need.
  for (const name of ["api", "worker", "database"])
    expect((await compose("ps", name, "--format", "{{.Ports}}").text()).includes("->")).toBe(false);
  expect((await compose("exec", "-T", "api", "id", "-u").text()).trim()).toBe("1000");
  expect((await compose("exec", "-T", "database", "ls", "/keys").text()).trim()).toBe("database");
  expect(await compose("exec", "-T", "web", "ls", "/keys").nothrow().text()).toBe("");

  const key = (await follow("The root key")).trim();
  expect(key).toMatch(/^[0-9a-f]{64}$/);
  // Made, and put back at once: the people and their secrets are the same.
  const newest = `$(ls ${backups} | grep hirz- | tail -1)`;
  writeFileSync(join(folder, "root-key.txt"), key);
  const back_ = await follow("Back up and put back", { "hirz-20261222-201500.dump": newest });
  expect(back_).toContain("Saved hirz-");
  expect(back_).toContain("with 2 people");
  expect((await read(boss)).value).toBe("survives everything");
  const [file] = readdirSync(backups);
  expect(await $`grep -c "survives everything" ${join(backups, file!)}`.quiet().nothrow().text()).toBe("0\n");

  await compose("--profile", "*", "down", "-v");
  await compose("up", "-d", "--build", "--wait");
  expect((await new Client(url, url).signIn(email, password)).status).toBe(401);
  await compose("stop", "api", "worker");
  expect(await tools("restore", file!)).toContain("with 2 people");

  // With the key of the new machine, the old secrets stay closed and nothing pretends otherwise.
  expect((await compose("up", "-d", "--build", "--wait").nothrow()).stderr.toString()).toContain("worker");
  expect((await compose("logs", "worker").quiet()).stdout.toString()).toContain("which is not configured");
  const lost = new Client(url, url);
  expect((await lost.signIn(email, password)).status).toBe(200);
  expect(await read(lost).catch((error) => error.status)).toBe(500);

  await $`docker compose -p ${project} ${files} run --rm -T tools root-key set < ${Buffer.from(`${key}\n`)}`
    .env(env)
    .quiet();
  await compose("restart", "api", "worker");
  await compose("up", "-d", "--build", "--wait");
  const back = new Client(url, url);
  expect((await back.signIn(email, password)).status).toBe(200);
  expect((await read(back)).value).toBe("survives everything");
}, 600_000);

test("a backup that cannot be read is refused, and the database in use stays as it is", async () => {
  writeFileSync(join(backups, "broken.dump"), "not a backup");
  await expect(tools("restore", "broken.dump")).rejects.toThrow();
  await expect(tools("restore", "missing.dump")).rejects.toThrow();
  const page = await fetch(`${url}/ready`.replace("/ready", "/openapi.json"));
  expect(page.status).toBe(200);
  expect(existsSync(join(backups, "broken.dump"))).toBe(true);
}, 60_000);

test("the image opens the screen of a Windows server", async () => {
  const there = await desktop("administrator");
  try {
    await $`docker network connect --alias office ${project}_default ${there.id}`.quiet();
    const boss = new Client(url, url);
    await boss.signUp("Omar");
    await boss.call(contract.organizations.create, { body: { name: "Office" } });
    await boss.call(contract.projects.create, { body: { name: "Office" } });
    const add = async (name: string, value: string) => {
      const secret = `${name}_PASSWORD`;
      await boss.call(contract.secrets.write, {
        project: "office",
        body: { ...place, secrets: [{ name: secret, value }] },
      });
      const password = { environment: "dev", path: "/", secret };
      const settings = { host: "office", port: 3389, username: there.name, password };
      const body = { ...place, name: name.toLowerCase(), kind: "windows" as const, settings };
      return boss.call(contract.accounts.create, { project: "office", body });
    };
    expect((await refused(add("WRONG", "not this one"))).message).toContain("cannot sign in");
    expect(await add("RIGHT", there.password)).toMatchObject({ kind: "windows", health: "works" });
  } finally {
    await there.stop();
  }
}, 180_000);

test("an update, the proxy for agents and a domain, as the guide says it", async () => {
  await follow("Update", { "git pull": "true" });
  await follow("Agents", {}, { HIRZ_PROXY_PORT: String(port + 1) });
  expect(await compose("ps", "proxy", "--format", "{{.Health}}").text()).toBe("healthy\n");
  // Nobody signs for this domain here. The door still opens, and sends everybody to the encrypted side.
  await follow("With a domain", {}, { HIRZ_URL: url });
  await until(() => fetch("http://127.0.0.1/", { redirect: "manual" }).then((one) => one.status === 308));
  await follow("Sell it to others");
}, 300_000);
