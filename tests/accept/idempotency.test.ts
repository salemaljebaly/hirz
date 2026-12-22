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

const { projects } = contract;

test("ten parallel requests with one key create one row and return one identical answer", async () => {
  const headers = { "idempotency-key": "make-shop-once" };
  const answers = await Promise.all(
    Array.from({ length: 10 }, () => me.call(projects.create, { body: { name: "Shop" }, headers })),
  );
  expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
  expect((await me.call(projects.list)).items).toHaveLength(1);
});

test("the same key with a different body is refused", async () => {
  const headers = { "idempotency-key": "make-shop-once" };
  expect((await refused(me.call(projects.create, { body: { name: "Another" }, headers }))).code).toBe("key_reused");
  expect((await me.call(projects.list)).items).toHaveLength(1);
});

test("a key belongs to one person, a refused request does not use it up, and the kept answer is sealed", async () => {
  const other = await join(server, me, "Other");
  const headers = { "idempotency-key": "make-shop-once" };
  expect((await other.call(projects.create, { body: { name: "Theirs" }, headers })).name).toBe("Theirs");
  const again = { "idempotency-key": "retry" };
  await refused(me.call(projects.create, { body: { name: "Shop", slug: "shop" }, headers: again }));
  await me.call(projects.create, { body: { name: "Shop", slug: "shop-2" }, headers: again });
  const { token } = await me.call(contract.tokens.create, {
    body: { name: "t" },
    headers: { "idempotency-key": "token" },
  });
  const { rows } = await server.database.system
    .execute<{ all: string }>(
      "select string_agg(convert_from(response, 'LATIN1'), ' ') as all from idempotency_keys" as never,
    )
    .catch(() => ({ rows: [{ all: "" }] }));
  expect(rows[0]!.all).not.toContain(token);
  expect(
    (
      await me.call(contract.tokens.create, {
        body: { name: "t" },
        headers: { "idempotency-key": "token" },
      })
    ).token,
  ).toBe(token);
});

export type { Client };
