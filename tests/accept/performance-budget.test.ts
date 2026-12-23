import { afterAll, beforeAll, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { $ } from "bun";
import { scratch } from "../support/scratch";
import { Client } from "../support/server";

/**
 * The whole server of `compose.yaml` on two processors: the database, the API,
 * the worker, the dashboard and the door. The callers have two others. Ten
 * minutes, or with QUICK one.
 */
const root = join(import.meta.dir, "../..");
const folder = scratch("hirz-load");
const port = 20_000 + Math.floor(Math.random() * 20_000);
const url = `http://localhost:${port}`;
const proxy = process.env.HTTPS_PROXY;
const files = [join(root, "compose.yaml"), join(folder, "two.json")];
const env = {
  ...process.env,
  COMPOSE_FILE: files.join(":"),
  COMPOSE_PROJECT_NAME: `hirz-load-${port}`,
  COMPOSE_PROGRESS: "quiet",
  HIRZ_WEB_PORT: String(port),
  ...(process.env.NODE_EXTRA_CA_CERTS && { HIRZ_BUILD_CA: process.env.NODE_EXTRA_CA_CERTS }),
};
const compose = (...args: string[]) => $`docker compose ${args}`.env(env).quiet();
const asked = { rate: 200, seconds: process.env.QUICK ? 60 : 600 };
let address: string;
let token: string;

beforeAll(async () => {
  const two = { cpuset: "0,1" };
  const own = { ...two, ...(proxy && { build: { network: "host", args: { HTTPS_PROXY: proxy } } }) };
  const services = { database: two, door: two, api: own, worker: own, web: own };
  writeFileSync(join(folder, "two.json"), JSON.stringify({ services }));
  await compose("up", "-d", "--build", "--wait");
  const boss = new Client(url, url);
  await boss.signUp("Boss");
  await boss.call(contract.organizations.create, { body: { name: "Home" } });
  await boss.call(contract.projects.create, { body: { name: "Shop" } });
  const secrets = Array.from({ length: 100 }, (_, i) => ({ name: `KEY_${i}`, value: crypto.randomUUID() }));
  await boss.call(contract.secrets.write, { project: "shop", body: { environment: "prod", secrets } });
  token = (await boss.call(contract.tokens.create, { body: { name: "Program", days: 1 } })).token;
  address = `${url}/v1/projects/shop/secrets?environment=prod&reveal=true&resolve=true`;
}, 600_000);
afterAll(async () => void (await compose("--profile", "*", "down", "-v").nothrow()), 60_000);

const load = async (rate: number, seconds: number) => {
  const run = JSON.stringify({ url: address, token, rate, seconds, expected: 100 });
  return JSON.parse(
    await $`taskset -c 2,3 ${process.execPath} ${root}/tests/support/load-run.ts ${run}`.quiet().text(),
  );
};

test("a folder of 100 secrets, 200 times a second: 95 of 100 answers within 50 ms, and no error", async () => {
  await load(50, 5);
  const found = await load(asked.rate, asked.seconds);
  console.info(`${asked.seconds} s:`, found);
  expect(found.errors).toEqual({});
  expect(found.answers).toBe(asked.rate * asked.seconds);
  expect(found.p95).toBeLessThan(50);
}, 700_000);
