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

test("every write in one request is one commit, with who, when and what", async () => {
  const place = { environment: "dev", path: "/c" };
  await me.call(secrets.write, {
    project,
    body: {
      ...place,
      message: "first",
      secrets: [
        { name: "A", value: "1" },
        { name: "B", value: "2" },
      ],
    },
  });
  await me.call(secrets.write, {
    project,
    body: {
      ...place,
      message: "second",
      secrets: [
        { name: "A", value: "3" },
        { name: "C", value: "4" },
      ],
    },
  });
  await me.call(secrets.delete, { project, body: { ...place, message: "third", names: ["B"] } });
  const { items } = await me.call(secrets.commits, {
    project,
    query: { environment: "dev", path: "/c" },
  });
  expect(items.map((c) => [c.number, c.message, c.actor.name, c.changes])).toEqual([
    [3, "third", "Owner", 1],
    [2, "second", "Owner", 2],
    [1, "first", "Owner", 2],
  ]);
  expect(Date.now() - Date.parse(items[0]!.createdAt)).toBeLessThan(60_000);
  const shown = await me.call(secrets.commit, {
    project,
    commit: items[1]!.id,
    query: { reveal: "true" },
  });
  expect(shown.differences.sort((a, b) => (a.name < b.name ? -1 : 1))).toMatchObject([
    { name: "A", kind: "update", before: "1", after: "3" },
    { name: "C", kind: "create", before: null, after: "4" },
  ]);
  const hidden = await me.call(secrets.commit, { project, commit: items[1]!.id });
  expect(JSON.stringify(hidden.differences)).not.toContain('"3"');
});

test("commits written at the same instant get one number each", async () => {
  await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      me.call(secrets.write, {
        project,
        body: { environment: "staging", path: "/", secrets: [{ name: `P${i}`, value: "x" }] },
      }),
    ),
  );
  const { items } = await me.call(secrets.commits, { project, query: { environment: "staging" } });
  expect(items.map((c) => c.number)).toEqual(Array.from({ length: 12 }, (_, i) => 12 - i));
});
void join;
void refused;

export type { Client };
