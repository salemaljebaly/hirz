import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { vaultServer } from "../servers/containers";
import { kindsOf, moveStory } from "../support/moves";
import { type SyncBench, syncBench } from "../support/syncs";

/** Against a real server in a container. OpenBao speaks the same API. */
let bench: SyncBench;
let vault: Awaited<ReturnType<typeof vaultServer>>;
beforeAll(async () => {
  [bench, vault] = await Promise.all([syncBench(), vaultServer()]);
}, 90_000);
afterAll(() => bench.server.stop());

const mountOf = async (version: "1" | "2") => {
  const mount = `kv-${crypto.randomUUID().slice(0, 8)}`;
  await vault.api("POST", `/sys/mounts/${mount}`, { type: "kv", options: { version } });
  return mount;
};
const values = { USER: "ada", PORT: 5432, OPTIONS: { ssl: true }, URL: "pg://${USER}@db", "with space": "x" };

test("the second version of the engine", async () => {
  const mount = await mountOf("2");
  const put = (path: string, data: object) => vault.api("POST", `/${mount}/data/${path}`, { data });
  for (let i = 0; i < 5; i++) await vault.api("GET", `/${mount}/config`).catch(() => Bun.sleep(300));
  await put("dev/api/db", { USER: "old" });
  await put("dev/api/db", values);
  await put("prod/api/db", { USER: "eve" });
  await put("prod/api", { KEY: "k" });
  await put("prod/gone", { KEY: "k" });
  await vault.api("DELETE", `/${mount}/data/prod/gone`);
  await vault.api("POST", `/${mount}/metadata/prod/api`, { custom_metadata: { owner: "ada" } });

  const connection = await bench.connect(vault);
  const field = { kind: "hashicorp-vault" as const, connection: connection.id, field: "mount" };
  const { items } = await bench.boss.call(contract.migrations.choices, { body: field });
  expect(items.map(({ value }) => value)).toContain(mount);

  const source = { mount, layout: "first-folder" };
  const { seen, project } = await moveStory(bench, "hashicorp-vault", source, vault, {
    "dev:/api/db/USER": "ada",
    "dev:/api/db/PORT": "5432",
    "dev:/api/db/OPTIONS": '{"ssl":true}',
    // Vault knows no references, so braces stay what they are.
    "dev:/api/db/URL": "pg://${USER}@db",
    "dev:/api/db/with_space": "x",
    "prod:/api/db/USER": "eve",
    "prod:/api/KEY": "k",
  });
  expect(kindsOf(seen)).toEqual([
    "deleted-secret prod/gone",
    "value-type dev/api/db/OPTIONS",
    "value-type dev/api/db/PORT",
    `version-history ${mount} 1`,
  ]);
  expect(seen.renamed).toEqual([{ kind: "secret", from: "with space", to: "with_space", where: "dev:/api/db" }]);
  const at = { environment: "prod", path: "/api" };
  const key = await bench.boss.call(contract.secrets.get, { project, name: "KEY", query: at });
  expect(key.metadata).toEqual({ owner: "ada" });
}, 60_000);

test("the first version, and only one folder of it", async () => {
  const mount = await mountOf("1");
  await vault.api("POST", `/${mount}/shop/db`, { USER: "ada" });
  await vault.api("POST", `/${mount}/other`, { USER: "eve" });
  const source = { mount, path: "/shop/", environment: "staging" };
  await moveStory(bench, "hashicorp-vault", source, vault, { "staging:/shop/db/USER": "ada" });
}, 60_000);
