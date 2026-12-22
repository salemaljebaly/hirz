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

import { sha256 } from "@hirz/crypto";
import { sql } from "drizzle-orm";

const { secrets, projects } = contract;

test("search by value finds duplicates without storing the value or an unkeyed hash of it", async () => {
  const value = "canary-duplicate-value";
  for (const environment of ["dev", "prod"])
    await me.call(secrets.write, {
      project,
      body: {
        environment,
        path: "/s",
        secrets: [
          { name: "DUP", value },
          { name: `OTHER_${environment.toUpperCase()}`, value: "x" },
        ],
      },
    });
  const byValue = await me.call(secrets.search, { project, body: { value } });
  expect(byValue.items.map((i) => i.environment)).toEqual(["dev", "prod"]);
  expect((await me.call(secrets.search, { project, body: { name: "other" } })).items).toHaveLength(2);
  expect((await me.call(secrets.search, { project, body: { name: "O%R" } })).items).toHaveLength(0);
  const { rows } = await server.database.system.execute<{ text: string }>(
    sql`select t::text as text from secret_versions t`,
  );
  const stored = rows.map((r) => r.text).join("\n");
  for (const hash of [
    value,
    sha256(value),
    Buffer.from(value).toString("hex"),
    new Bun.CryptoHasher("sha512").update(value).digest("hex"),
    new Bun.CryptoHasher("md5").update(value).digest("hex"),
  ])
    expect(stored).not.toContain(hash);
});

test("equal values in two projects do not look equal in the database", async () => {
  await me.call(projects.create, { body: { name: "Other" } });
  await me.call(secrets.write, {
    project: "other",
    body: {
      environment: "dev",
      path: "/",
      secrets: [{ name: "DUP", value: "canary-duplicate-value" }],
    },
  });
  const { rows } = await server.database.system.execute<{ n: number }>(
    sql`select count(distinct v.fingerprint)::int as n from secret_versions v join secrets s on s.id = v.secret_id where s.name = 'DUP'`,
  );
  expect(rows[0]!.n).toBe(2);
});

test("searching by value needs the right to read values", async () => {
  const viewer = await join(server, me, "Names");
  await me.call(projects.grant, {
    project,
    body: { principal: { kind: "user", id: viewer.person.id }, role: "names-only" },
  });
  expect((await viewer.call(secrets.search, { project, body: { value: "canary-duplicate-value" } })).items).toEqual([]);
  expect((await viewer.call(secrets.search, { project, body: { name: "DUP" } })).items).toHaveLength(2);
});
void refused;

export type { Client };
