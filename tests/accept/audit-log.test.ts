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

import { inOrganization } from "@hirz/db";
import { sql } from "drizzle-orm";

const { secrets, projects, audit } = contract;

test("the application role cannot update or delete a row", async () => {
  await me.call(projects.create, { body: { name: "Shop" } });
  for (const statement of [
    "update audit_events set action = 'x'",
    "delete from audit_events",
    "truncate audit_events",
  ]) {
    const attempt = inOrganization(server.services.app, me.organization.id, (tx) => tx.execute(sql.raw(statement)));
    expect(
      await attempt.then(
        () => "allowed",
        (e) => String(e.cause),
      ),
    ).toContain("permission denied");
  }
  const change = server.services.system.execute(sql`update audit_events set action = 'x'`);
  expect(
    await change.then(
      () => "allowed",
      (e) => String(e.cause),
    ),
  ).toContain("permission denied");
});

test("reads and writes are recorded with who and where, and never with a value", async () => {
  await me.call(secrets.write, {
    project: "shop",
    body: {
      environment: "dev",
      path: "/",
      message: "m",
      secrets: [{ name: "A", value: "canary-audit", comment: "canary-audit" }],
    },
  });
  await me.call(secrets.get, {
    project: "shop",
    name: "A",
    query: { environment: "dev", reveal: "true" },
  });
  await me.call(secrets.search, { project: "shop", body: { value: "canary-audit" } });
  const { token } = await me.call(contract.tokens.create, { body: { name: "t" } });
  const { items } = await me.call(audit.list, { query: {} });
  expect(items.map((i) => i.action)).toEqual(
    expect.arrayContaining(["secrets.write", "secrets.get", "secrets.search", "tokens.create", "projects.create"]),
  );
  expect(items.find((i) => i.action === "secrets.get")).toMatchObject({
    target: "dev:/A",
    outcome: "allowed",
    actor: { name: "Owner" },
    details: { revealed: true },
  });
  const { rows } = await server.database.system.execute<{ all: string }>(
    sql`select string_agg(t::text, E'\n') as all from audit_events t`,
  );
  for (const hidden of ["canary-audit", token, me.person.password]) expect(rows[0]!.all).not.toContain(hidden);
});

test("a refused request is recorded with the actor and the reason", async () => {
  const other = await join(server, me, "Curious");
  await refused(other.call(contract.organizations.invite, { body: { email: "x@example.com" } }));
  await refused(other.call(projects.get, { project: "shop" }));
  const { items } = await me.call(audit.list, { query: { outcome: "refused" } });
  expect(items).toMatchObject([
    { action: "projects.get", actor: { name: "Curious" }, details: { reason: "not_found" } },
    {
      action: "organizations.invite",
      actor: { name: "Curious" },
      details: { reason: "not_allowed" },
    },
  ]);
  expect((await refused(other.call(audit.list, { query: {} }))).status).toBe(403);
});

export type { Client };
