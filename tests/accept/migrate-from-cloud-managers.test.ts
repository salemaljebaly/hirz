import { afterAll, beforeAll, expect, test } from "bun:test";
import type { MigrationKind } from "@hirz/contracts";
import { motoServer } from "../servers/containers";
import { kindsOf, moveStory } from "../support/moves";
import { clouds } from "../support/services/clouds";
import { type SyncBench, syncBench } from "../support/syncs";

let bench: SyncBench;
beforeAll(async () => {
  bench = await syncBench();
}, 30_000);
afterAll(() => bench.server.stop());

test("AWS Secrets Manager", async () => {
  const { call, ...stand } = await motoServer("secretsmanager");
  const root = `shop-${crypto.randomUUID().slice(0, 8)}`;
  const put = (name: string, more: object) => call("CreateSecret", { Name: `${root}/${name}`, ...more });
  await put("prod/db", { SecretString: '{"username":"ada","port":5432}', Description: "The database" });
  await put("prod/api-key", { SecretString: "k-${1}", Tags: [{ Key: "team", Value: "web" }] });
  await put("prod/text", { SecretBinary: Buffer.from("only text").toString("base64") });
  await put("prod/cert", { SecretBinary: Buffer.from([255, 0, 1]).toString("base64") });
  // More than one page.
  await Promise.all(Array.from({ length: 105 }, (_, i) => put(`many/n${i}`, { SecretString: String(i) })));
  const expected = {
    [`prod:/${root}/prod/db/username`]: "ada",
    [`prod:/${root}/prod/db/port`]: "5432",
    [`prod:/${root}/prod/api-key`]: "k-${1}",
    [`prod:/${root}/prod/text`]: "only text",
    [`prod:/${root}/prod/cert`]: "/wAB",
    ...Object.fromEntries(Array.from({ length: 105 }, (_, i) => [`prod:/${root}/many/n${i}`, String(i)])),
  };
  const source = { prefix: `${root}/` };
  const { seen } = await moveStory(bench, "aws-secrets-manager", source, stand, expected);
  expect(kindsOf(seen)).toEqual([`binary ${root}/prod/cert`, `value-type ${root}/prod/db/port`]);
}, 120_000);

test("AWS Parameter Store", async () => {
  const { call, ...stand } = await motoServer("ssm");
  const root = `/shop-${crypto.randomUUID().slice(0, 8)}`;
  const put = (name: string, Value: string, Type = "SecureString") =>
    call("PutParameter", { Name: `${root}/${name}`, Value, Type });
  await Promise.all(Array.from({ length: 12 }, (_, i) => put(`dev/many/n${i}`, String(i))));
  await put("prod/db/password", "secret");
  await put("prod/hosts", "a,b", "StringList");
  const { seen } = await moveStory(bench, "aws-parameter-store", { path: root, layout: "first-folder" }, stand, {
    "prod:/db/password": "secret",
    "prod:/hosts": "a,b",
    ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`dev:/many/n${i}`, String(i)])),
  });
  expect(kindsOf(seen)).toEqual([`value-type ${root}/prod/hosts`]);
}, 60_000);

/** These two only against stand-ins that behave as the documentation says. */
for (const [title, sync, kind, source, left] of [
  [
    "Google Secret Manager",
    "gcp-secret-manager",
    "gcp-secret-manager",
    { project: "shop" },
    ["deleted-secret DATABASE_URL"],
  ],
  ["Azure Key Vault", "azure-key-vault", "azure-key-vault", { vault: "shop" }, []],
] as [string, keyof typeof clouds, MigrationKind, object, string[]][])
  test(title, async () => {
    const stand = await clouds[sync]!();
    bench.road.use(stand);
    for (let i = 0; i < 5; i++) stand.there.set(`NAME-${i}`, `value ${i}`);
    stand.there.set("DB", '{"user":"ada"}');
    const { seen } = await moveStory(bench, kind, { ...source, environment: "live" }, stand, {
      ...Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`live:/NAME-${i}`, `value ${i}`])),
      [`live:/${Object.keys(stand.there.values)[0]}`]: "theirs",
      "live:/DB/user": "ada",
    });
    expect(kindsOf(seen)).toEqual(left);
    expect(bench.road.writes).toEqual([]);
  }, 30_000);
