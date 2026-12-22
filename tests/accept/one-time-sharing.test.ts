import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { type Client, join, owner, refused, type TestServer, testServer } from "../support/server";

let server: TestServer;
let me: Awaited<ReturnType<typeof owner>>;
beforeAll(async () => {
  server = await testServer();
  me = await owner(server);
  await me.call(contract.projects.create, { body: { name: "Shop" } });
}, 60_000);
afterAll(() => server.stop());

const { shares, organizations } = contract;
const sealed = Buffer.from("sealed in the browser").toString("base64url");

test("ten parallel opens of a one-view link show the value once", async () => {
  const { id } = await me.call(shares.create, { body: { kind: "send", content: sealed } });
  const visitors = Array.from({ length: 10 }, () => server.client());
  const results = await Promise.allSettled(visitors.map((v) => v.call(shares.open, { share: id })));
  const seen = results.filter((r) => r.status === "fulfilled");
  expect(seen).toHaveLength(1);
  expect(seen[0]!.value.content).toBe(sealed);
  expect((await refused(server.client().call(shares.peek, { share: id }))).status).toBe(404);
  const { rows } = await server.database.system.execute<{ content: Buffer | null }>(
    `select content from shares where id = '${id}'` as never,
  );
  expect(rows[0]!.content).toBeNull();
});

test("a password is needed when there is one, and guessing it is slowed down", async () => {
  const { id } = await me.call(shares.create, {
    body: { kind: "send", content: sealed, password: "open sesame", views: 3 },
  });
  const visitor = server.client();
  expect((await refused(visitor.call(shares.open, { share: id }))).status).toBe(403);
  expect((await visitor.call(shares.open, { share: id, body: { password: "open sesame" } })).content).toBe(sealed);
  for (let i = 0; i < 8; i++) await refused(visitor.call(shares.open, { share: id, body: { password: `x${i}` } }));
  expect((await refused(visitor.call(shares.open, { share: id, body: { password: "open sesame" } }))).status).toBe(429);
});

test("a request for a secret is answered once and read only by the one who asked", async () => {
  const { id } = await me.call(shares.create, { body: { kind: "request", title: "API key" } });
  const both = await Promise.allSettled(
    [1, 2].map(() => server.client().call(shares.fill, { share: id, body: { content: sealed } })),
  );
  expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect((await me.call(shares.answer, { share: id })).content).toBe(sealed);
  const other = await join(server, me, "Other");
  expect((await refused(other.call(shares.answer, { share: id }))).status).toBe(404);
});

test("links for members only, and the limits of the organisation, hold", async () => {
  const { id } = await me.call(shares.create, {
    body: { kind: "send", content: sealed, membersOnly: true },
  });
  expect((await refused(server.client().call(shares.open, { share: id }))).status).toBe(403);
  expect((await me.call(shares.open, { share: id })).content).toBe(sealed);
  await me.call(organizations.update, {
    body: { settings: { sharing: { maxDays: 1, external: false } } },
  });
  expect((await refused(me.call(shares.create, { body: { kind: "send", content: sealed } }))).code).toBe("rule_broken");
  expect(
    (
      await refused(
        me.call(shares.create, {
          body: { kind: "send", content: sealed, membersOnly: true, minutes: 3000 },
        }),
      )
    ).code,
  ).toBe("rule_broken");
});

export type { Client };
