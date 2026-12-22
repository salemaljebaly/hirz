import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { localRootKey, newKey, open } from "@hirz/crypto";
import { organizationKeys, projectKeys, secretVersions } from "@hirz/db";
import { sql } from "drizzle-orm";
import { Keys } from "../../apps/api/src/core/keys";
import { type Client, owner, type TestServer, testServer } from "../support/server";

const { secrets, projects } = contract;
let server: TestServer;
let me: Client;
const project = "shop";
const at = { environment: "dev", path: "/" };
const put = (value: string) => me.call(secrets.write, { project, body: { ...at, secrets: [{ name: "A", value }] } });
beforeAll(async () => {
  server = await testServer();
  me = await owner(server);
  await me.call(projects.create, { body: { name: "Shop" } });
}, 60_000);
afterAll(() => server.stop());

test("the database alone, without the root key, decrypts nothing", async () => {
  await put("canary-dump");
  const db = server.database.system;
  const [organization] = await db.select().from(organizationKeys);
  const [wrapped] = await db.select().from(projectKeys);
  const [version] = await db.select().from(secretVersions);
  // Everything an attacker holds is tried as a key for everything else.
  const material = [organization!.wrapped, wrapped!.wrapped, version!.sealed, version!.fingerprint];
  const candidates = material.flatMap((b) =>
    Array.from({ length: Math.max(0, b.length - 31) }, (_, i) => Buffer.from(b.subarray(i, i + 32))),
  );
  const context = {
    org: version!.orgId,
    project: version!.projectId,
    environment: (await db.execute<{ id: string }>(sql`select environment_id as id from secrets`)).rows[0]!.id,
    secret: version!.secretId,
    version: 1,
  };
  for (const key of candidates) expect(() => open(key, version!.sealed, context)).toThrow();
  const stranger = new Keys(localRootKey(newKey(), organization!.rootKeyId));
  expect(stranger.project(db, organization!.orgId, version!.projectId)).rejects.toThrow();
});

test("rotating a project key keeps every old version readable and encrypts new writes with the new key", async () => {
  await me.call(projects.rotateKey, { project });
  await put("after the rotation");
  const { items } = await me.call(secrets.versions, {
    project,
    name: "A",
    query: { ...at, reveal: "true" },
  });
  expect(items.map((i) => i.value)).toEqual(["after the rotation", "canary-dump"]);
  const rows = await server.database.system.select().from(secretVersions);
  expect(rows.sort((a, b) => a.version - b.version).map((r) => r.sealed.readUInt32BE(1))).toEqual([1, 2]);
  await me.call(secrets.write, {
    project,
    body: { ...at, secrets: [{ name: "B", value: "canary-dump" }] },
  });
  await put("canary-dump");
  expect((await me.call(secrets.search, { project, body: { value: "canary-dump" } })).items).toHaveLength(2);
});

test("rewrapping under a new root key is resumable after a crash", async () => {
  for (let i = 0; i < 6; i++) await owner(server, `Other${i}`);
  const db = server.database.system;
  const oldRoot = server.services.keys["root" as never] as ReturnType<typeof localRootKey>;
  const fresh = localRootKey(newKey(), "fresh");
  let left = 3;
  const crashing = {
    ...fresh,
    wrap: async (...args: Parameters<typeof fresh.wrap>) => {
      if (left-- === 0) throw new Error("the process died");
      return fresh.wrap(...args);
    },
  };
  expect(new Keys(crashing, oldRoot).moveToCurrentRoot(db, 2)).rejects.toThrow("the process died");
  const count = async () =>
    (
      await db.execute<{ id: string; n: number }>(
        sql`select root_key_id as id, count(*)::int as n from organization_keys group by 1 order by 2`,
      )
    ).rows.map((r) => r.n);
  expect(await count()).toEqual([3, 4]);
  // Between the crash and the next run, both halves are readable.
  const both = new Keys(fresh, oldRoot);
  const [mine] = await db.select().from(projectKeys);
  await both.project(db, mine!.orgId, mine!.projectId);
  expect(await both.moveToCurrentRoot(db)).toBe(4);
  expect(await count()).toEqual([7]);
  const only = new Keys(fresh);
  const keys = await only.project(db, mine!.orgId, mine!.projectId);
  expect(keys.newest).toBe(2);
  expect(await only.moveToCurrentRoot(db)).toBe(0);
});
