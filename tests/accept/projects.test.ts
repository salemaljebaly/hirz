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

const { projects, secrets } = contract;

test("a new project starts with development, staging and production", async () => {
  const project = await me.call(projects.create, { body: { name: "متجر Shop" } });
  expect(project.slug).toBe("mtjr-shop");
  expect(project.environments.map((e) => e.slug)).toEqual(["dev", "staging", "prod"]);
  expect((await me.call(projects.create, { body: { name: "Shop" } })).slug).toBe("shop");
  expect((await me.call(projects.create, { body: { name: "Shop" } })).slug).toMatch(/^shop-[0-9a-f]{6}$/);
});

test("deleting a protected project is refused, and a deleted project can be restored for 30 days", async () => {
  await me.call(projects.create, { body: { name: "Keep", slug: "keep" } });
  await me.call(secrets.write, {
    project: "keep",
    body: { environment: "dev", path: "/", secrets: [{ name: "A", value: "still here" }] },
  });
  await me.call(projects.update, { project: "keep", body: { deletionProtected: true } });
  expect((await refused(me.call(projects.delete, { project: "keep" }))).code).toBe("protected");
  const { id } = await me.call(projects.update, {
    project: "keep",
    body: { deletionProtected: false },
  });
  await me.call(projects.delete, { project: "keep" });
  expect((await refused(me.call(projects.get, { project: "keep" }))).status).toBe(404);
  expect((await me.call(projects.list, { query: { deleted: "true" } })).items.map((p) => p.id)).toEqual([id]);
  await me.call(projects.restore, { project: id });
  expect(
    (
      await me.call(secrets.get, {
        project: "keep",
        name: "A",
        query: { environment: "dev", reveal: "true" },
      })
    ).value,
  ).toBe("still here");

  const { cleanUp } = await import("../../apps/api/src/modules/cleanup");
  await me.call(projects.delete, { project: id });
  const age = (days: number) =>
    server.database.system.execute(
      `update projects set deleted_at = now() - interval '${days} days' where id = '${id}'` as never,
    );
  await age(29);
  await cleanUp(server.services);
  expect((await me.call(projects.list, { query: { deleted: "true" } })).items).toHaveLength(1);
  await age(31);
  await cleanUp(server.services);
  expect((await refused(me.call(projects.restore, { project: id }))).status).toBe(404);
});

test("somebody without access cannot learn that a project exists", async () => {
  await me.call(projects.create, { body: { name: "Hidden", slug: "hidden" } });
  const other = await join(server, me, "Other");
  const hidden = await refused(other.call(projects.get, { project: "hidden" }));
  const missing = await refused(other.call(projects.get, { project: "nothing-here" }));
  expect([hidden.status, hidden.code, hidden.message.replace("hidden", "")]).toEqual([
    missing.status,
    missing.code,
    missing.message.replace("nothing-here", ""),
  ]);
  expect((await other.call(projects.list)).items).toEqual([]);
});

test("a role that ends, ends at its minute without a restart or a job", async () => {
  const other = await join(server, me, "Short");
  await me.call(projects.grant, {
    project: "hidden",
    body: {
      principal: { kind: "user", id: other.person.id },
      role: "viewer",
      expiresAt: new Date(Date.now() + 1200).toISOString(),
    },
  });
  await other.call(projects.get, { project: "hidden" });
  await Bun.sleep(1300);
  expect((await refused(other.call(projects.get, { project: "hidden" }))).status).toBe(404);
});

export type { Client };
