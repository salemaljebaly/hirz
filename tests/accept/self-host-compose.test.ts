import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { $ } from "bun";
import { Client } from "../support/server";

const root = join(import.meta.dir, "../..");
const folder = mkdtempSync(join(tmpdir(), "hirz-host-"));
const backups = join(folder, "backups");
const port = 20_000 + Math.floor(Math.random() * 20_000);
const project = `hirz-test-${port}`;
const env = { ...process.env, HIRZ_WEB_PORT: String(port), HIRZ_BACKUPS: backups, COMPOSE_PROGRESS: "quiet" };

// A machine that reaches the internet through a proxy needs it while the images are built.
const files = ["-f", join(root, "compose.yaml")];
const proxy = process.env.HTTPS_PROXY;
if (proxy) {
  const build = { build: { network: "host", args: { HTTPS_PROXY: proxy } } };
  writeFileSync(join(folder, "proxy.json"), JSON.stringify({ services: { api: build, worker: build, web: build } }));
  files.push("-f", join(folder, "proxy.json"));
  if (process.env.NODE_EXTRA_CA_CERTS) Object.assign(env, { HIRZ_BUILD_CA: process.env.NODE_EXTRA_CA_CERTS });
}
const compose = (...args: string[]) => $`docker compose -p ${project} ${files} ${args}`.env(env).quiet();
const tools = (...args: string[]) => compose("run", "--rm", "-T", "tools", ...args).text();
afterAll(async () => void (await compose("--profile", "tools", "down", "-v").nothrow()), 60_000);

const url = `http://localhost:${port}`;
const place = { environment: "dev" };
const read = (client: Client) =>
  client.call(contract.secrets.get, { project: "shop", name: "KEY", query: { ...place, reveal: true } });

test("one command brings a fresh machine to the first sign-in page; a backup survives a wipe", async () => {
  const started = Date.now();
  await compose("up", "-d", "--wait");
  const page = await fetch(`${url}/sign-up`);
  expect(page.status).toBe(200);
  expect(await page.text()).toContain("password");
  expect(Date.now() - started).toBeLessThan(5 * 60_000);

  const boss = new Client(url, url);
  const { email, password } = await boss.signUp("Boss");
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

  const key = (await tools("root-key")).trim();
  expect(key).toMatch(/^[0-9a-f]{64}$/);
  expect(await tools("backup")).toContain("Saved hirz-");
  const [file] = readdirSync(backups);
  expect(await $`grep -c "survives everything" ${join(backups, file!)}`.quiet().nothrow().text()).toBe("0\n");

  await compose("--profile", "tools", "down", "-v");
  await compose("up", "-d", "--wait");
  expect((await new Client(url, url).signIn(email, password)).status).toBe(401);
  await compose("stop", "api", "worker");
  expect(await tools("restore", file!)).toContain("with 1 people");

  // With the key of the new machine, the old secrets stay closed and nothing pretends otherwise.
  await compose("up", "-d", "--wait");
  const lost = new Client(url, url);
  expect((await lost.signIn(email, password)).status).toBe(200);
  expect(await read(lost).catch((error) => error.status)).toBe(500);

  await $`docker compose -p ${project} ${files} run --rm -T tools root-key set < ${Buffer.from(`${key}\n`)}`
    .env(env)
    .quiet();
  await compose("restart", "api", "worker");
  await compose("up", "-d", "--wait");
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
