import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { type Client, owner, refused, type TestServer, testServer } from "../support/server";

const { secrets, projects } = contract;
let server: TestServer;
let me: Client;
const project = "shop";
const dev = { environment: "dev", path: "/" };
beforeAll(async () => {
  server = await testServer();
  me = await owner(server);
  await me.call(projects.create, { body: { name: "Shop" } });
}, 60_000);
afterAll(() => server.stop());

const write = (list: { name: string; value?: string; version?: number; newName?: string }[], place = dev) =>
  me.call(secrets.write, { project, body: { ...place, secrets: list } });
const read = async (name: string, place = dev) =>
  (await me.call(secrets.get, { project, name, query: { ...place, reveal: "true" } })).value;

test("create, read, update, rename, move and delete", async () => {
  await write([{ name: "URL", value: "one" }]);
  expect(await read("URL")).toBe("one");
  expect((await me.call(secrets.get, { project, name: "URL", query: dev })).value).toBeNull();
  await write([{ name: "URL", value: "two" }]);
  await write([{ name: "URL", newName: "ADDRESS" }]);
  expect(await read("ADDRESS")).toBe("two");
  expect((await refused(read("URL"))).status).toBe(404);
  await me.call(secrets.move, {
    project,
    body: { ...dev, names: ["ADDRESS"], to: { environment: "prod", path: "/web" } },
  });
  expect(await read("ADDRESS", { environment: "prod", path: "/web" })).toBe("two");
  expect((await refused(read("ADDRESS"))).status).toBe(404);
  await me.call(secrets.delete, {
    project,
    body: { environment: "prod", path: "/web", names: ["ADDRESS"] },
  });
  expect((await refused(read("ADDRESS", { environment: "prod", path: "/web" }))).status).toBe(404);
});

test("two people saving the same secret: the second sees a conflict, not a silent overwrite", async () => {
  await write([{ name: "SHARED", value: "start" }]);
  const both = await Promise.allSettled([
    write([{ name: "SHARED", value: "a", version: 1 }]),
    write([{ name: "SHARED", value: "b", version: 1 }]),
  ]);
  const lost = both.filter((r) => r.status === "rejected");
  expect(lost).toHaveLength(1);
  expect(lost[0]!.reason).toMatchObject({
    status: 409,
    code: "conflict",
    details: { seen: 1, current: 2 },
  });
  expect((await refused(write([{ name: "SHARED", value: "c", version: 0 }]))).code).toBe("conflict");
});

test("a bulk write of 1,000 secrets is all or nothing", async () => {
  const list = Array.from({ length: 1000 }, (_, i) => ({ name: `BULK_${i}`, value: `v${i}` }));
  const place = { environment: "staging", path: "/bulk" };
  await refused(write([...list.slice(0, 999), { name: "BULK_999", version: 7, value: "x" }], place));
  expect((await refused(me.call(secrets.list, { project, query: place }))).status).toBe(404);
  const done = await write(list, place);
  expect(done.secrets).toHaveLength(1000);
  const { items } = await me.call(secrets.list, { project, query: { ...place, reveal: "true" } });
  expect(items).toHaveLength(1000);
  expect(items.find((i) => i.name === "BULK_123")?.value).toBe("v123");
  const { items: commits } = await me.call(secrets.commits, {
    project,
    query: { environment: "staging" },
  });
  expect(commits).toHaveLength(1);
}, 30_000);

test("two secrets can swap their names in one commit", async () => {
  const place = { environment: "dev", path: "/swap" };
  await write(
    [
      { name: "A", value: "a" },
      { name: "B", value: "b" },
    ],
    place,
  );
  await write([{ name: "A", newName: "T" }], place);
  await write([{ name: "B", newName: "A" }], place);
  expect(await read("A", place)).toBe("b");
  expect((await refused(write([{ name: "A", newName: "T" }], place))).code).toBe("already_exists");
});

test("nothing about a value is stored in the clear", async () => {
  await write([{ name: "CANARY", value: "canary-7f3a91-value" }]);
  const { rows } = await server.database.system.execute<{ name: string }>(
    "select table_name as name from information_schema.tables where table_schema = 'public'" as never,
  );
  for (const { name } of rows) {
    const found = await server.database.system.execute(
      `select count(*)::int as n from ${name} t where t::text like '%canary-7f3a91-value%' or t::text like '%${Buffer.from("canary-7f3a91-value").toString("hex")}%'` as never,
    );
    expect({ name, n: found.rows[0]!.n }).toEqual({ name, n: 0 });
  }
  expect(server.logs.join("\n")).not.toContain("canary-7f3a91-value");
});
