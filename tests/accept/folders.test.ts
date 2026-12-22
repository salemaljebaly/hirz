import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { type Client, join, owner, refused, type TestServer, testServer } from "../support/server";

let server: TestServer;
let me: Awaited<ReturnType<typeof owner>>;
beforeAll(async () => {
  server = await testServer();
  me = await owner(server);
}, 60_000);
afterAll(() => server.stop());

const { projects, secrets, folders } = contract;
const project = "shop";
const put = (environment: string, path: string, values: Record<string, string>) =>
  me.call(secrets.write, {
    project,
    body: {
      environment,
      path,
      secrets: Object.entries(values).map(([name, value]) => ({ name, value })),
    },
  });

test("replicating a folder shows the exact differences before it writes", async () => {
  await me.call(projects.create, { body: { name: "Shop" } });
  await put("dev", "/api", { SAME: "1", NEW: "2", OTHER: "3" });
  await put("dev", "/api/db", { DEEP: "4" });
  await put("prod", "/api", { SAME: "1", OTHER: "x", ONLY_PROD: "y" });
  const body = { from: "dev", path: "/api", to: ["prod"] };
  const plan = await me.call(folders.replicate, { project, body });
  expect(plan).toMatchObject({ applied: false });
  expect(plan.changes.map((c) => `${c.kind} ${c.path} ${c.name}`)).toEqual(["create /api NEW", "create /api/db DEEP"]);
  const prod = async () =>
    (
      await me.call(secrets.list, {
        project,
        query: { environment: "prod", path: "/api", recursive: "true", reveal: "true" },
      })
    ).items.map((i) => `${i.name}=${i.value}`);
  expect(await prod()).toEqual(["ONLY_PROD=y", "OTHER=x", "SAME=1"]);
  const done = await me.call(folders.replicate, {
    project,
    body: { ...body, overwrite: true, apply: true },
  });
  expect(done.changes).toHaveLength(3);
  expect(await prod()).toEqual(["NEW=2", "ONLY_PROD=y", "OTHER=3", "SAME=1", "DEEP=4"]);
});

test("the comparison marks what is missing and what differs, without values", async () => {
  await put("dev", "/web", { A: "canary-compare", B: "same", E: "" });
  await put("prod", "/web", { A: "other", B: "same" });
  const { items, total } = await me.call(folders.compare, { project, query: { path: "/web" } });
  expect(total).toBe(3);
  const cell = (name: string) => items.find((i) => i.name === name)!.environments.map((e) => [e.state, e.group]);
  expect(cell("A")).toEqual([
    ["set", 1],
    ["missing", null],
    ["set", 2],
  ]);
  expect(cell("B")).toEqual([
    ["set", 1],
    ["missing", null],
    ["set", 1],
  ]);
  expect(cell("E")[0]![0]).toBe("empty");
  expect(JSON.stringify(items)).not.toContain("canary-compare");
});

test("a folder is made, moved with everything in it, and deleted", async () => {
  await me.call(folders.create, { project, body: { environment: "dev", path: "/a/b/c" } });
  await put("dev", "/a/b", { X: "1" });
  await me.call(folders.move, { project, body: { environment: "dev", path: "/a", to: "/z" } });
  const paths = async () =>
    (await me.call(folders.list, { project, query: { environment: "dev" } })).items.map((f) => f.path);
  expect(await paths()).toEqual(expect.arrayContaining(["/z", "/z/b", "/z/b/c"]));
  expect(
    (
      await me.call(secrets.get, {
        project,
        name: "X",
        query: { environment: "dev", path: "/z/b", reveal: "true" },
      })
    ).value,
  ).toBe("1");
  expect(
    (await refused(me.call(folders.move, { project, body: { environment: "dev", path: "/z", to: "/z/b/z" } }))).status,
  ).toBe(400);
  await me.call(folders.delete, { project, body: { environment: "dev", path: "/z" } });
  expect((await paths()).filter((p) => p.startsWith("/z"))).toEqual([]);
});
void join;

export type { Client };
