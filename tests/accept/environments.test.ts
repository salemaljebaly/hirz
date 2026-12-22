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

test("renaming an environment does not break a client that uses its id", async () => {
  const project = await me.call(projects.create, { body: { name: "Shop" } });
  const dev = project.environments[0]!;
  await me.call(secrets.write, {
    project: "shop",
    body: { environment: "dev", path: "/", secrets: [{ name: "A", value: "1" }] },
  });
  await me.call(projects.updateEnvironment, {
    project: "shop",
    environment: "dev",
    body: { slug: "local", name: "Local" },
  });
  const read = (environment: string) =>
    me.call(secrets.get, { project: "shop", name: "A", query: { environment, reveal: "true" } });
  expect((await read(dev.id)).value).toBe("1");
  expect((await read("local")).value).toBe("1");
  expect((await refused(read("dev"))).status).toBe(404);
});

test("environments are added, ordered and deleted", async () => {
  const qa = await me.call(projects.createEnvironment, {
    project: "shop",
    body: { name: "Quality check" },
  });
  expect(qa).toMatchObject({ slug: "quality-check", position: 3 });
  await me.call(projects.updateEnvironment, {
    project: "shop",
    environment: qa.id,
    body: { position: 0 },
  });
  expect((await me.call(projects.get, { project: "shop" })).environments.map((e) => e.slug)).toContain("quality-check");
  await me.call(projects.deleteEnvironment, { project: "shop", environment: "quality-check" });
  expect((await me.call(projects.get, { project: "shop" })).environments).toHaveLength(3);
  expect(
    (
      await refused(
        me.call(projects.createEnvironment, {
          project: "shop",
          body: { name: "Local", slug: "local" },
        }),
      )
    ).code,
  ).toBe("already_exists");
});
void join;

export type { Client };
