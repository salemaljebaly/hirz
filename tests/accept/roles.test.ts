import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract, type Route } from "@hirz/contracts";
import { hashToken, newToken } from "@hirz/crypto";
import { organizationActions, organizationRoles, projectActions, projectRoles } from "@hirz/permissions";
import { sql } from "drizzle-orm";
import { Refusal } from "../../apps/api/src/core/errors";
import { type Client, join, owner, refused, type TestServer, testServer } from "../support/server";

let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
beforeAll(async () => {
  server = await testServer();
  boss = await owner(server, "Boss");
  await boss.call(contract.projects.create, { body: { name: "Shop" } });
}, 60_000);
afterAll(() => server.stop());

const give = (person: Client & { person: { id: string } }, role: string) =>
  boss.call(contract.projects.grant, {
    project: "shop",
    body: { principal: { kind: "user", id: person.person.id }, role },
  });

test("a person cannot give a role that holds more than their own, by any way there is", async () => {
  const { projects, organizations, groups, tokens } = contract;
  const admin = await join(server, boss, "Admin", "admin");
  const lead = await join(server, boss, "Lead");
  const friend = await join(server, boss, "Friend");
  const target = { kind: "user", id: friend.person.id } as const;
  const no = async (work: Promise<unknown>) => expect((await refused(work)).code).toBe("not_allowed");

  // In a project: a role that manages access but reads no value cannot give a role that does.
  await boss.call(organizations.createRole, {
    body: {
      scope: "project",
      slug: "gatekeeper",
      name: "Gatekeeper",
      rules: [
        { effect: "allow", actions: ["project.read", "access.read", "access.manage", "secrets.list"] },
        { effect: "allow", actions: ["secrets.read"], environments: ["dev"] },
      ],
    },
  });
  await give(lead, "gatekeeper");
  const at = { project: "shop" };
  await no(lead.call(projects.grant, { ...at, body: { principal: target, role: "developer" } }));
  await no(
    lead.call(projects.grant, {
      ...at,
      body: { principal: target, rules: [{ effect: "allow", actions: ["secrets.read"] }] },
    }),
  );
  await no(
    lead.call(projects.grant, {
      ...at,
      body: { principal: target, rules: [{ effect: "allow", actions: ["secrets.*"], environments: ["dev"] }] },
    }),
  );
  const fine = await lead.call(projects.grant, {
    ...at,
    body: { principal: target, rules: [{ effect: "allow", actions: ["secrets.read"], environments: ["dev"] }] },
  });
  expect(fine.rules).toHaveLength(1);

  // In the organisation: by a role, a new role, an invitation, a group and an attribute.
  const { items } = await boss.call(organizations.members, {});
  const memberId = (who: Client & { person: { id: string } }) => items.find((m) => m.userId === who.person.id)!.id;
  await no(admin.call(organizations.updateMember, { member: memberId(friend), body: { role: "owner" } }));
  await no(admin.call(organizations.updateMember, { member: memberId(admin), body: { role: "owner" } }));
  await no(admin.call(organizations.invite, { body: { email: "new@example.com", role: "owner" } }));
  await no(
    admin.call(organizations.createRole, {
      body: {
        scope: "organization",
        slug: "sly",
        name: "Sly",
        rules: [{ effect: "allow", actions: ["projects.all"] }],
      },
    }),
  );
  await no(admin.call(groups.create, { body: { name: "Owners", role: "owner" } }));
  // The administrator manages groups but is in no project, so a group with access there is closed.
  const crew = await boss.call(groups.create, { body: { name: "Crew" } });
  await boss.call(projects.grant, { ...at, body: { principal: { kind: "group", id: crew.id }, role: "developer" } });
  await no(admin.call(groups.add, { group: "crew", body: { kind: "user", id: admin.person.id } }));
  // An attribute that opens a path is a right too.
  await boss.call(organizations.createRole, {
    body: {
      scope: "project",
      slug: "by-team",
      name: "By team",
      rules: [
        { effect: "allow", actions: ["project.read"] },
        { effect: "allow", actions: ["secrets.read"], paths: ["/teams/$" + "{team}/**"] },
      ],
    },
  });
  await give(admin, "by-team");
  await no(admin.call(organizations.updateMember, { member: memberId(admin), body: { attributes: { team: "pay" } } }));

  // A token that was made narrow cannot give what it leaves out.
  const { token } = await boss.call(tokens.create, {
    body: { name: "Narrow", limits: [{ effect: "allow", actions: ["project.read", "access.manage", "access.read"] }] },
  });
  const narrow = server.client();
  narrow.token = token;
  await no(narrow.call(projects.grant, { ...at, body: { principal: target, role: "developer" } }));
});

test("the last owner stays, also when two owners remove each other at the same moment", async () => {
  const { organizations } = contract;
  const host = await owner(server, "First");
  const second = await join(server, host, "Second", "owner");
  const { items } = await host.call(organizations.members, {});
  const id = (user: string) => items.find((m) => m.userId === user)!.id;
  await Promise.allSettled([
    host.call(organizations.removeMember, { member: id(second.person.id) }),
    second.call(organizations.removeMember, { member: id(host.person.id) }),
  ]);
  const { rows } = await server.database.system.execute<{ n: number }>(
    sql`select count(*)::int as n from members where org_id = ${host.organization.id} and role = 'owner'`,
  );
  expect(rows[0]!.n).toBe(1);
});

test("a generated matrix of every role by every route matches the permission table", async () => {
  // Every handler is replaced with one that says it was reached, so only the door is tested, over HTTP.
  const entries = [...server.api.entries.values()].filter(
    (e) => !e.open && !["public", "signed-in"].includes(e.route.access),
  );
  for (const entry of entries) {
    entry.route = { ...entry.route, body: undefined, query: {} } as Route;
    entry.handler = async () => {
      throw new Refusal("unavailable", "Reached.");
    };
  }
  expect(entries.length).toBeGreaterThan(80);
  const orgActions = new Set(Object.keys(organizationActions));
  /** The table, read in the simplest way there is. */
  const holds = (rules: { effect: string; actions: string[] }[], action: string) =>
    rules.some((r) => r.effect === "allow" && (r.actions.includes("*") || r.actions.includes(action)));

  const system = server.database.system;
  const { rows } = await system.execute<{ id: string; org_id: string }>(sql`select id, org_id from projects limit 1`);
  const place = rows[0]!;
  const personWith = async (orgRole: string, projectRole: string | null) => {
    const client = server.client();
    const { id } = await client.signUp("Role");
    await system.execute(
      sql`insert into members (id, org_id, user_id, role) values (${Bun.randomUUIDv7()}, ${place.org_id}, ${id}, ${orgRole})`,
    );
    if (projectRole)
      await system.execute(sql`insert into grants (id, org_id, project_id, principal_kind, principal_id, role, created_by)
        values (${Bun.randomUUIDv7()}, ${place.org_id}, ${place.id}, 'user', ${id}, ${projectRole}, 'test')`);
    const token = newToken("hzp");
    await system.execute(sql`insert into tokens (id, org_id, kind, principal_kind, principal_id, name, hash, hint)
      values (${Bun.randomUUIDv7()}, ${place.org_id}, 'personal', 'user', ${id}, 'matrix', ${hashToken(token)}, 'x')`);
    client.token = token;
    return client;
  };
  const wrong: string[] = [];
  let checked = 0;
  const check = async (who: string, client: Client, has: (action: string) => boolean) => {
    for (const { id, route } of entries) {
      const inProject = route.path.includes("{project}");
      const path = route.path
        .replace("{project}", place.id)
        .replace(/\{\w+\}/g, "00000000-0000-4000-8000-000000000000");
      const response = await client.fetch(path, { method: route.method });
      const { error } = await response.json();
      const answer = error.message === "Reached." ? "reached" : error.code;
      const expected = inProject && !has("project.read") ? "not_found" : has(route.access) ? "reached" : "not_allowed";
      checked++;
      if (answer !== expected) wrong.push(`${who} ${id}: ${answer}, expected ${expected}`);
    }
  };
  for (const role of organizationRoles)
    await check(role.slug, await personWith(role.slug, null), (action) =>
      orgActions.has(action) ? holds(role.rules, action) : holds(role.rules, "projects.all"),
    );
  for (const role of projectRoles)
    await check(`project ${role.slug}`, await personWith("none", role.slug), (action) =>
      orgActions.has(action) ? action === "organization.read" : holds(role.rules, action),
    );
  expect(wrong).toEqual([]);
  expect(checked).toBe(entries.length * (organizationRoles.length + projectRoles.length));
  expect(Object.keys(projectActions).length).toBeGreaterThan(20);
}, 120_000);
