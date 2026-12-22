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

const { secrets, projects, organizations } = contract;
const at = { environment: "dev", path: "/" };

test("no other member, owner included, can read an override through any endpoint", async () => {
  const dev = await join(server, me, "Dev");
  await me.call(projects.grant, {
    project,
    body: { principal: { kind: "user", id: dev.person.id }, role: "developer" },
  });
  await me.call(secrets.write, {
    project,
    body: { ...at, secrets: [{ name: "DB", value: "shared" }] },
  });
  await dev.call(secrets.write, {
    project,
    body: {
      ...at,
      personal: true,
      secrets: [
        { name: "DB", value: "canary-personal" },
        { name: "ONLY_MINE", value: "canary-personal" },
      ],
    },
  });

  const own = await dev.call(secrets.list, {
    project,
    query: { ...at, reveal: "true", personal: "true" },
  });
  expect(own.items.map((i) => [i.name, i.value, i.personal])).toEqual([
    ["DB", "canary-personal", true],
    ["ONLY_MINE", "canary-personal", true],
  ]);
  expect((await dev.call(secrets.get, { project, name: "DB", query: { ...at, reveal: "true" } })).value).toBe("shared");

  const { items: commits } = await dev.call(secrets.commits, {
    project,
    query: { environment: "dev" },
  });
  const seen: unknown[] = [];
  for (const reveal of ["true", "false"]) {
    for (const personal of ["true", "false"]) {
      const query = { ...at, reveal, personal };
      seen.push(
        await me.call(secrets.list, { project, query: { ...query, recursive: "true" } }),
        await me.call(secrets.list, { project, query: { ...query, resolve: "true" } }),
      );
      seen.push(
        await me.call(secrets.get, { project, name: "DB", query }),
        await me.call(secrets.versions, { project, name: "DB", query }),
      );
      expect((await refused(me.call(secrets.get, { project, name: "ONLY_MINE", query }))).status).toBe(404);
      expect((await refused(me.call(secrets.versions, { project, name: "ONLY_MINE", query }))).status).toBe(404);
    }
    for (const c of commits) seen.push(await me.call(secrets.commit, { project, commit: c.id, query: { reveal } }));
  }
  seen.push(
    await me.call(secrets.search, { project, body: { value: "canary-personal" } }),
    await me.call(secrets.search, { project, body: { name: "ONLY" } }),
  );
  seen.push(await me.call(secrets.commits, { project, query: { environment: "dev" } }));
  expect(JSON.stringify(seen)).not.toContain("canary-personal");
  expect(JSON.stringify(seen)).not.toContain("ONLY_MINE");

  // Looking at the product as the other person does not open it either.
  const { items: members } = await me.call(organizations.members, {});
  await me.call(organizations.assumeMember, {
    member: members.find((m) => m.userId === dev.person.id)!.id,
    body: { reason: "support" },
  });
  const assumed = await me.call(secrets.list, {
    project,
    query: { ...at, reveal: "true", personal: "true" },
  });
  expect(assumed.items.map((i) => [i.name, i.value])).toEqual([["DB", "shared"]]);
  expect(
    (
      await refused(
        me.call(secrets.write, {
          project,
          body: { ...at, personal: true, secrets: [{ name: "DB", value: "x" }] },
        }),
      )
    ).status,
  ).toBe(403);
  await me.call(organizations.stopAssuming);
});

export type { Client };
