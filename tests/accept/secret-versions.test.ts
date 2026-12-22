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

const { secrets } = contract;
const at = { environment: "dev", path: "/" };

test("restoring version 2 creates a new version whose value equals version 2, and history keeps every version", async () => {
  for (const value of ["one", "two", "three"])
    await me.call(secrets.write, { project, body: { ...at, secrets: [{ name: "KEY", value }] } });
  await me.call(secrets.restore, { project, name: "KEY", body: { ...at, version: 2 } });
  const { items } = await me.call(secrets.versions, {
    project,
    name: "KEY",
    query: { ...at, reveal: "true" },
  });
  expect(items.map((v) => [v.version, v.value, v.current])).toEqual([
    [4, "two", true],
    [3, "three", false],
    [2, "two", false],
    [1, "one", false],
  ]);
  const old = await me.call(secrets.get, {
    project,
    name: "KEY",
    query: { ...at, reveal: "true", version: 1 },
  });
  expect(old.value).toBe("one");
});

test("a value that did not change makes no version and no commit", async () => {
  await me.call(secrets.write, {
    project,
    body: { ...at, secrets: [{ name: "SAME", value: "x" }] },
  });
  const again = await me.call(secrets.write, {
    project,
    body: { ...at, secrets: [{ name: "SAME", value: "x" }] },
  });
  expect(again).toMatchObject({ commit: null, secrets: [{ version: 1 }] });
});

test("without reveal no version shows its value", async () => {
  const { items } = await me.call(secrets.versions, { project, name: "KEY", query: at });
  expect(items.every((v) => v.value === null)).toBe(true);
});
void join;
void refused;

export type { Client };
