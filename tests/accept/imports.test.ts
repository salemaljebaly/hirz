import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { type Client, join, owner, refused, type TestServer, testServer } from "../support/server";

let server: TestServer;
let me: Awaited<ReturnType<typeof owner>>;
const project = "shop";
beforeAll(async () => {
  server = await testServer();
  me = await owner(server);
  await me.call(contract.projects.create, { body: { name: "Shop" } });
}, 60_000);
afterAll(() => server.stop());

const { secrets, folders } = contract;
const put = (environment: string, path: string, values: Record<string, string>) =>
  me.call(secrets.write, {
    project,
    body: {
      environment,
      path,
      secrets: Object.entries(values).map(([name, value]) => ({ name, value })),
    },
  });
const all = async (environment: string, path: string) => {
  const { items } = await me.call(secrets.list, {
    project,
    query: { environment, path, reveal: "true", resolve: "true" },
  });
  return Object.fromEntries(items.map((i) => [i.name, i.value]));
};
const link = (list: [string, string][], path = "/app") =>
  me.call(folders.setImports, {
    project,
    body: {
      environment: "prod",
      path,
      imports: list.map(([environment, p]) => ({ environment, path: p })),
    },
  });

test("the same imports in a different order give the documented different result", async () => {
  await put("dev", "/a", { X: "a", A: "a", OWN: "a" });
  await put("dev", "/b", { X: "b", B: "b" });
  await put("prod", "/app", { OWN: "own" });
  await link([
    ["dev", "/a"],
    ["dev", "/b"],
  ]);
  expect(await all("prod", "/app")).toEqual({ X: "b", A: "a", B: "b", OWN: "own" });
  await link([
    ["dev", "/b"],
    ["dev", "/a"],
  ]);
  expect(await all("prod", "/app")).toEqual({ X: "a", A: "a", B: "b", OWN: "own" });
});

test("imports of imports are followed, and a circle ends", async () => {
  await put("prod", "/c", { DEEP: "${OWN}!", OWN: "c" });
  await link([["prod", "/app"]], "/c");
  await link([["prod", "/c"]], "/app");
  expect(await all("prod", "/c")).toMatchObject({ OWN: "c", DEEP: "c!" });
  expect(await all("prod", "/app")).toMatchObject({ OWN: "own", DEEP: "c!" });
});

test("a folder that moves keeps the imports that point to it", async () => {
  await link([["dev", "/a"]]);
  await me.call(folders.move, { project, body: { environment: "dev", path: "/a", to: "/z/a" } });
  expect(await all("prod", "/app")).toMatchObject({ A: "a" });
});
void join;
void refused;

export type { Client };
