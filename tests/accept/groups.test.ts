import { expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { sql } from "drizzle-orm";
import { join, owner, refused, testServer } from "../support/server";

const { groups, projects, organizations, secrets, templates } = contract;

test("removing a person from a group removes exactly the access it gave", async () => {
  const server = await testServer();
  const boss = await owner(server, "Boss");
  for (const name of ["One", "Two", "Three"]) await boss.call(projects.create, { body: { name } });
  const kim = await join(server, boss, "Kim");
  const user = { kind: "user", id: kim.person.id } as const;
  const visible = async () => (await kim.call(projects.list)).items.map((p) => p.slug).sort();
  const crew = await boss.call(groups.create, { body: { name: "Crew", role: "auditor" } });
  const other = await boss.call(groups.create, { body: { name: "Other" } });
  const grant = (project: string, principal: { kind: "user" | "group"; id: string }, role: string) =>
    boss.call(projects.grant, { project, body: { principal, role } });
  await grant("one", { kind: "group", id: crew.id }, "admin");
  await grant("two", { kind: "group", id: crew.id }, "developer");
  await grant("two", { kind: "group", id: other.id }, "viewer");
  await grant("three", user, "viewer");
  expect(await visible()).toEqual(["three"]);
  expect((await refused(kim.call(contract.audit.list, {}))).code).toBe("not_allowed");

  for (const group of ["crew", "other"]) await boss.call(groups.add, { group, body: user });
  expect(await visible()).toEqual(["one", "three", "two"]);
  await kim.call(contract.audit.list, {});
  const write = (project: string) =>
    kim.call(secrets.write, { project, body: { environment: "dev", secrets: [{ name: "K", value: "v" }] } });
  await write("two");
  expect((await boss.call(groups.list, {})).items.map((g) => [g.slug, g.members])).toEqual([
    ["crew", 1],
    ["other", 1],
  ]);

  await boss.call(groups.remove, { group: "crew", ...{ kind: "user", principal: kim.person.id } });
  // What came from elsewhere stays: the other group, and the grant of their own.
  expect(await visible()).toEqual(["three", "two"]);
  expect((await refused(write("two"))).code).toBe("not_allowed");
  expect((await refused(kim.call(contract.audit.list, {}))).code).toBe("not_allowed");

  // Deleting a group leaves no grant behind that a later group could inherit.
  await boss.call(groups.delete, { group: "other" });
  expect(await visible()).toEqual(["three"]);
  const { rows } = await server.database.system.execute<{ n: number }>(
    sql`select count(*)::int as n from grants where principal_kind = 'group' and principal_id = ${other.id}`,
  );
  expect(rows[0]!.n).toBe(0);
  // Leaving the organisation takes the groups along.
  const { items } = await boss.call(organizations.members, { query: { search: "kim" } });
  await boss.call(groups.add, { group: "crew", body: user });
  await boss.call(organizations.removeMember, { member: items[0]!.id });
  expect((await boss.call(groups.members, { group: "crew" })).items).toEqual([]);
  await server.stop();
});

test("two projects from one template are identical when compared", async () => {
  const server = await testServer();
  const boss = await owner(server, "Boss");
  await boss.call(groups.create, { body: { name: "Crew" } });
  await boss.call(groups.create, { body: { name: "Leads" } });
  await boss.call(organizations.createRole, {
    body: {
      scope: "project",
      slug: "ops",
      name: "Operations",
      rules: [{ effect: "allow", actions: ["project.read", "secrets.list"] }],
    },
  });
  const model = await boss.call(projects.create, { body: { name: "Model" } });
  await boss.call(projects.createEnvironment, { project: "model", body: { name: "Demo" } });
  const { items } = await boss.call(groups.list, {});
  for (const [slug, role] of [
    ["crew", "ops"],
    ["leads", "admin"],
  ] as const)
    await boss.call(projects.grant, {
      project: "model",
      body: { principal: { kind: "group", id: items.find((g) => g.slug === slug)!.id }, role },
    });
  await boss.call(contract.policies.create, {
    project: "model",
    body: {
      kind: "change",
      name: "Production",
      environments: ["prod"],
      steps: [{ approvers: [{ kind: "group", id: items[1]!.id }], needed: 1 }],
    },
  });
  const template = await boss.call(templates.create, { body: { name: "House style", project: "model" } });
  const [a, b] = await Promise.all(
    ["First", "Second"].map((name) => boss.call(projects.create, { body: { name, template: template.id } })),
  );
  const compared = async (project: string) =>
    (await boss.call(templates.create, { body: { name: `Copy of ${project}`, project } })).content;
  const [first, second, original] = [await compared(a!.slug), await compared(b!.slug), await compared(model.slug)];
  expect(first).toEqual(second);
  expect(first).toEqual(original);
  expect(first.environments.map((e) => e.slug)).toEqual(["dev", "staging", "prod", "demo"]);
  expect(first.groups).toHaveLength(2);
  expect(first.policies).toHaveLength(1);
  // Changing the template later leaves the projects alone.
  await boss.call(templates.update, {
    template: template.id,
    body: { content: { environments: [{ name: "Only", slug: "only" }] } },
  });
  expect(await compared("first").catch(() => null)).toBeNull();
  await server.stop();
});

test("a member of one sub-organisation cannot learn that another exists", async () => {
  const server = await testServer();
  const boss = await owner(server, "Boss");
  const parent = boss.organization.id;
  const enter = (organization: string) => boss.call(organizations.enter, { organization });
  const red = await boss.call(organizations.create, { body: { name: "Red Unit", parent: true } });
  await enter(parent);
  const blue = await boss.call(organizations.create, { body: { name: "Blue Unit", parent: true } });
  await enter(blue.id);
  await boss.call(projects.create, { body: { name: "Hidden" } });
  await enter(red.id);
  const kim = await join(server, boss, "Kim", "admin");
  const seen: string[] = [];
  for (const { route } of server.api.entries.values()) {
    if (route.method !== "GET") continue;
    const path = route.path.replace(/\{organization\}/, blue.id).replace(/\{\w+\}/g, "hidden");
    const answer = await (await kim.fetch(path)).text();
    seen.push(answer);
  }
  const text = seen.join("\n");
  expect(text).toContain("Red Unit");
  for (const unknown of ["Blue Unit", "blue-unit", blue.id, "Hidden", "Boss Ltd", parent])
    expect(text).not.toContain(unknown);
  expect((await refused(kim.call(organizations.enter, { organization: blue.id }))).code).toBe("not_found");
  // The same name in another unit is answered as if it were free.
  await kim.call(projects.create, { body: { name: "Hidden", slug: "hidden" } });
  // The parent sees both.
  await enter(parent);
  expect((await boss.call(organizations.subs)).items.map((o) => o.name)).toEqual(["Blue Unit", "Red Unit"]);
  await server.stop();
});

test("actions while looking as somebody else are recorded under the real person", async () => {
  const server = await testServer();
  const boss = await owner(server, "Boss");
  await boss.call(projects.create, { body: { name: "Shop" } });
  await boss.call(projects.create, { body: { name: "Closed" } });
  const kim = await join(server, boss, "Kim");
  await boss.call(projects.grant, {
    project: "shop",
    body: { principal: { kind: "user", id: kim.person.id }, role: "developer" },
  });
  const { items } = await boss.call(organizations.members, { query: { search: "kim" } });
  await boss.call(organizations.assumeMember, { member: items[0]!.id, body: { reason: "Kim sees nothing" } });
  expect((await boss.call(projects.list)).items.map((p) => p.slug)).toEqual(["shop"]);
  await boss.call(secrets.write, {
    project: "shop",
    body: { environment: "dev", secrets: [{ name: "K", value: "v" }] },
  });
  // Nothing that would last beyond the look: no token, no second mask.
  expect((await refused(boss.call(contract.tokens.create, { body: { name: "Stolen" } }))).code).toBe("not_allowed");
  expect(
    (await refused(boss.call(organizations.assumeMember, { member: items[0]!.id, body: { reason: "again" } }))).code,
  ).toBe("not_allowed");
  await boss.call(organizations.stopAssuming);
  const { items: events } = await boss.call(contract.audit.list, { query: { action: "secrets.write" } });
  expect(events[0]!.actor.name).toBe("Kim");
  expect(events[0]!.onBehalfOf).toContain("Boss");
  // An administrator has fewer rights than the owner, so the look is closed.
  const admin = await join(server, boss, "Admin", "admin");
  expect(
    (await refused(admin.call(organizations.assumeMember, { member: items[0]!.id, body: { reason: "curious" } }))).code,
  ).toBe("not_allowed");
  await server.stop();
});
