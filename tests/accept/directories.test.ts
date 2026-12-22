import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { sql } from "drizzle-orm";
import { syncDirectories } from "../../apps/api/src/modules/directories/github";
import { network } from "../support/clouds";
import { join, owner, refused, type TestServer, testServer } from "../support/server";

const { directories, groups, organizations, projects, signIn, tokens } = contract;
type Json = Record<string, unknown>;

/** GitHub, as far as teams go. */
const github = {
  teams: new Map([
    [7, { slug: "platform", name: "Platform", people: [101, 102] }],
    [8, { slug: "design", name: "Design", people: [102] }],
  ]),
  fails: false,
};
const answers = (request: Request) => {
  const { pathname, searchParams } = new URL(request.url);
  if (request.headers.get("authorization") !== "Bearer github-secret-token") return new Response("{}", { status: 401 });
  if (github.fails && pathname.includes("/design/")) return new Response("{}", { status: 502 });
  const all = [...github.teams].map(([id, { slug, name }]) => ({ id, slug, name }));
  const team = /\/teams\/(\w+)\/members$/.exec(pathname)?.[1];
  const items = team ? [...github.teams.values()].find((t) => t.slug === team)!.people.map((id) => ({ id })) : all;
  const page = Number(searchParams.get("page"));
  return Response.json(items.slice((page - 1) * 100, page * 100));
};

let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
beforeAll(async () => {
  server = await testServer({ HIRZ_OWN_DOMAINS: "corp.example" }, { send: network({ "api.github.com": answers }) });
  boss = await owner(server, "Boss");
  const { id } = await boss.call(signIn.addDomain, { body: { domain: "corp.example" } });
  await boss.call(signIn.verifyDomain, { domain: id });
}, 30_000);
afterAll(() => server.stop());

async function connect(name: string) {
  const made = await boss.call(directories.create, { body: { kind: "scim", name } });
  const say = async (method: string, path: string, body?: Json | string, token = made.token!) => {
    const response = await server.client().fetch(`/scim/v2${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/scim+json" },
      ...(body !== undefined && { body: body as Json }),
    });
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : {}) as Json & { id: string } };
  };
  return { ...made, token: made.token!, say };
}
const member = async (email: string) => {
  const { items } = await boss.call(organizations.members, { query: { search: email } });
  return items.find((m) => m.email === email);
};
const inGroup = async (name: string) => {
  const { items } = await boss.call(groups.list, {});
  const group = items.find((g) => g.name === name)!;
  return (await boss.call(groups.members, { group: group.slug })).items.map((m) => m.email).sort();
};
const user = "urn:ietf:params:scim:schemas:core:2.0:User";
const group = "urn:ietf:params:scim:schemas:core:2.0:Group";
const enterprise = "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User";
const patch = (...Operations: Json[]) => ({ schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], Operations });

test("the messages of Okta: look, make, change with PUT, deactivate with a value alone", async () => {
  const { say } = await connect("Okta");
  const none = await say(
    "GET",
    `/Users?filter=${encodeURIComponent('userName eq "ann@corp.example"')}&startIndex=1&count=100`,
  );
  expect(none.body).toMatchObject({ totalResults: 0, startIndex: 1, Resources: [] });
  const ann = {
    schemas: [user],
    userName: "ann@corp.example",
    name: { givenName: "Ann", familyName: "Okta" },
    emails: [{ primary: true, value: "ann@corp.example", type: "work" }],
    displayName: "Ann Okta",
    locale: "en-US",
    externalId: "00u1abcd",
    groups: [],
    password: "a password that Okta made up",
    active: true,
  };
  const made = await say("POST", "/Users", ann);
  expect(made.status).toBe(201);
  expect(made.body).toMatchObject({ userName: "ann@corp.example", externalId: "00u1abcd", active: true });
  expect(JSON.stringify(made.body)).not.toContain("made up");
  expect((await say("POST", "/Users", ann)).body).toMatchObject({ status: "409", scimType: "uniqueness" });
  expect(await member("ann@corp.example")).toMatchObject({ name: "Ann Okta", role: "member" });
  const at = `/Users/${made.body.id}`;
  expect((await say("GET", at)).body.id).toBe(made.body.id);
  await say("PUT", at, { ...ann, title: "Lead", id: made.body.id });
  expect((await member("ann@corp.example"))?.attributes).toMatchObject({ title: "Lead" });
  // Groups: made empty, then filled with a PATCH.
  const crew = await say("POST", "/Groups", { schemas: [group], displayName: "Okta crew", members: [] });
  expect(crew.status).toBe(201);
  const add = { op: "add", path: "members", value: [{ value: made.body.id, display: "ann@corp.example" }] };
  expect((await say("PATCH", `/Groups/${crew.body.id}`, patch(add))).status).toBe(200);
  expect(await inGroup("Okta crew")).toEqual(["ann@corp.example"]);
  const rename = { op: "replace", value: { id: crew.body.id, displayName: "Okta team" } };
  await say("PATCH", `/Groups/${crew.body.id}`, patch(rename));
  const remove = { op: "remove", path: `members[value eq "${made.body.id}"]` };
  await say("PATCH", `/Groups/${crew.body.id}`, patch(remove));
  expect(await inGroup("Okta team")).toEqual([]);
  const off = await say("PATCH", at, patch({ op: "replace", value: { active: false } }));
  expect(off.body.active).toBe(false);
  expect((await member("ann@corp.example"))?.suspended).toBe(true);
  await say("PATCH", at, patch({ op: "replace", value: { active: true } }));
  expect((await member("ann@corp.example"))?.suspended).toBe(false);
});

test("the messages of Entra ID: words for yes and no, capitals, and paths inside values", async () => {
  const { say } = await connect("Entra ID");
  expect((await say("GET", `/Users?filter=${encodeURIComponent('externalId eq "bo.entra"')}`)).body.totalResults).toBe(
    0,
  );
  const made = await say("POST", "/Users", {
    schemas: [user, enterprise],
    externalId: "bo.entra",
    userName: "bo@corp.example",
    active: true,
    displayName: "Bo Entra",
    emails: [{ primary: true, type: "work", value: "bo@corp.example" }],
    meta: { resourceType: "User" },
    name: { formatted: "Bo Entra", familyName: "Entra", givenName: "Bo" },
    [enterprise]: { department: "Security" },
  });
  expect(made.status).toBe(201);
  expect((await member("bo@corp.example"))?.attributes).toMatchObject({ department: "Security" });
  const at = `/Users/${made.body.id}`;
  const changed = await say(
    "PATCH",
    at,
    patch(
      { op: "Replace", path: `${enterprise}:department`, value: "Platform" },
      { op: "Add", path: 'emails[type eq "work"].value', value: "bo@corp.example" },
      { op: "Replace", path: "name.familyName", value: "Later" },
      { op: "Add", path: "title", value: "Engineer" },
    ),
  );
  expect(changed.status).toBe(200);
  expect(changed.body).toMatchObject({ name: { familyName: "Later" } });
  expect((await member("bo@corp.example"))?.attributes).toMatchObject({ department: "Platform", title: "Engineer" });
  const team = await say("POST", "/Groups", { schemas: [group], externalId: "g-1", displayName: "Entra team" });
  const people = [{ value: made.body.id }];
  await say("PATCH", `/Groups/${team.body.id}`, patch({ op: "Add", path: "members", value: people }));
  expect(await inGroup("Entra team")).toEqual(["bo@corp.example"]);
  const short = await say("GET", `/Groups/${team.body.id}?excludedAttributes=members`);
  expect(short.body.members).toBeUndefined();
  const found = await say("GET", `/Groups?filter=${encodeURIComponent('displayName eq "entra team"')}`);
  expect(found.body.totalResults).toBe(1);
  // Entra ID says who leaves in the value, not in the path.
  await say("PATCH", `/Groups/${team.body.id}`, patch({ op: "Remove", path: "members", value: people }));
  expect(await inGroup("Entra team")).toEqual([]);
  const off = await say("PATCH", at, patch({ op: "Replace", path: "active", value: "False" }));
  expect(off.body.active).toBe(false);
  expect((await member("bo@corp.example"))?.suspended).toBe(true);
  expect((await say("DELETE", at)).status).toBe(204);
  expect((await say("GET", at)).body).toMatchObject({ status: "404" });
  expect(await member("bo@corp.example")).toBeUndefined();
});

test("the messages of JumpCloud: groups with their members, PUT for everything", async () => {
  const { say } = await connect("JumpCloud");
  const cy = {
    schemas: [user],
    userName: "cy",
    name: { givenName: "Cy", familyName: "Jump" },
    emails: [{ type: "work", primary: true, value: "cy@corp.example" }],
    active: true,
    externalId: "5f0c",
  };
  const made = await say("POST", "/Users", cy);
  expect(made.status).toBe(201);
  expect((await member("cy@corp.example"))?.name).toBe("Cy Jump");
  const team = await say("POST", "/Groups", {
    schemas: [group],
    displayName: "Jump team",
    members: [{ value: made.body.id }],
  });
  expect(await inGroup("Jump team")).toEqual(["cy@corp.example"]);
  await say("PUT", `/Groups/${team.body.id}`, { schemas: [group], displayName: "Jump team", members: [] });
  expect(await inGroup("Jump team")).toEqual([]);
  await say("PUT", `/Users/${made.body.id}`, { ...cy, active: false });
  expect((await member("cy@corp.example"))?.suspended).toBe(true);
  expect((await say("DELETE", `/Groups/${team.body.id}`)).status).toBe(204);
  const config = await say("GET", "/ServiceProviderConfig");
  expect(config.body).toMatchObject({ patch: { supported: true }, bulk: { supported: false } });
  for (const path of ["/ResourceTypes", "/Schemas"]) expect((await say("GET", path)).status).toBe(200);
});

test("deactivating a person ends their sessions and tokens at once", async () => {
  const { say } = await connect("Ends");
  const dee = server.client();
  const { id, password } = await dee.signUp("Dee", "dee@corp.example");
  const made = await say("POST", "/Users", { userName: "dee@corp.example", active: true, name: { formatted: "Dee" } });
  await dee.signIn("dee@corp.example", password);
  const { token } = await dee.call(tokens.create, { body: { name: "Laptop", days: 30 } });
  const machine = Object.assign(server.client(), { token });
  await machine.call(projects.list);
  await say("PATCH", `/Users/${made.body.id}`, patch({ op: "replace", path: "active", value: false }));
  expect((await refused(dee.call(projects.list))).code).toBe("not_signed_in");
  expect((await refused(machine.call(projects.list))).code).toBe("not_signed_in");
  const { rows } = await server.database.system.execute<{ n: number }>(
    sql`select count(*)::int as n from auth."session" where "userId"::text = ${id}`,
  );
  expect(rows[0]!.n).toBe(0);
  // Coming back opens the door, but the old token stays dead.
  await say("PATCH", `/Users/${made.body.id}`, patch({ op: "replace", path: "active", value: true }));
  expect((await refused(machine.call(projects.list))).code).toBe("not_signed_in");
});

test("a directory cannot reach further than its organisation, its domain and the last owner", async () => {
  const { say, token, id } = await connect("Limits");
  const other = await connect("Neighbour");
  expect((await say("GET", "/Users", undefined, "hzd_wrong")).status).toBe(401);
  expect((await say("POST", "/Users", { userName: "x@elsewhere.example" })).body).toMatchObject({ status: "400" });
  const eve = await say("POST", "/Users", { userName: "eve@corp.example" });
  expect((await other.say("GET", `/Users/${eve.body.id}`)).status).toBe(404);
  expect((await other.say("DELETE", `/Users/${eve.body.id}`)).status).toBe(404);
  for (const filter of ['userName co "e"', "userName eq x", "a b c", 'password eq "x"'])
    expect((await say("GET", `/Users?filter=${encodeURIComponent(filter)}`)).body).toMatchObject({
      scimType: "invalidFilter",
    });
  expect((await say("PATCH", `/Users/${eve.body.id}`, patch({ op: "replace", path: "a..b[", value: 1 }))).status).toBe(
    400,
  );
  expect((await say("PATCH", `/Users/${eve.body.id}`, patch({ op: "explode", path: "title" }))).status).toBe(400);
  expect((await say("PATCH", `/Users/${eve.body.id}`, { wrong: true })).status).toBe(400);
  // A group of people here cannot be taken over by its name.
  await boss.call(groups.create, { body: { name: "Admins", role: "admin" } });
  const same = await say("POST", "/Groups", { displayName: "Admins", members: [{ value: eve.body.id }] });
  expect(same.status).toBe(201);
  expect((await member("eve@corp.example"))?.role).toBe("member");
  expect((await boss.call(groups.members, { group: "admins" })).items).toEqual([]);
  // The last owner stays, whatever the directory says.
  const alone = await owner(server, "Alone");
  await server.database.system.execute(
    sql`update auth."user" set email = 'alone@corp.example' where id::text = ${alone.person.id}`,
  );
  await server.database.system.execute(
    sql`delete from members where org_id = ${boss.organization.id} and role = 'owner'`,
  );
  await server.database.system.execute(
    sql`insert into members (org_id, user_id, role) values (${boss.organization.id}, ${alone.person.id}, 'owner')`,
  );
  const last = await say("POST", "/Users", { userName: "alone@corp.example", active: true });
  const off = await say("PATCH", `/Users/${last.body.id}`, patch({ op: "replace", value: { active: false } }));
  expect(off.body).toMatchObject({ status: "409" });
  expect((await say("DELETE", `/Users/${last.body.id}`)).status).toBe(409);
  await server.database.system.execute(
    sql`insert into members (org_id, user_id, role) values (${boss.organization.id}, ${boss.person.id}, 'owner')`,
  );
  // A new token ends the old one, and without the directory nothing answers.
  const next = await boss.call(directories.update, { directory: id, body: { newToken: true } });
  expect((await say("GET", "/Users")).status).toBe(401);
  expect((await say("GET", "/Users", undefined, next.token!)).status).toBe(200);
  await boss.call(directories.delete, { directory: id });
  expect((await say("GET", "/Users", undefined, next.token!)).status).toBe(401);
  expect(token).toStartWith("hzd_");
});

describe("teams of GitHub", () => {
  test("whoever leaves the team loses the group at the next sync", async () => {
    const [gus, hal] = [await join(server, boss, "Gus"), await join(server, boss, "Hal")];
    const link = (id: string, account: string) =>
      server.database.system.execute(
        sql`insert into auth."account" (id, "accountId", "providerId", "userId", "createdAt", "updatedAt") values (gen_random_uuid(), ${account}, 'github', ${id}::uuid, now(), now())`,
      );
    await link(gus.person.id, "101");
    await link(hal.person.id, "102");
    const { id } = await boss.call(directories.create, {
      body: { kind: "github", name: "GitHub", settings: { organization: "acme", token: "github-secret-token" } },
    });
    const sync = () => syncDirectories(server.services, { id });
    await sync();
    const people = async (name: string) => (await inGroup(name)).length;
    expect([await people("Platform"), await people("Design")]).toEqual([2, 1]);
    // A half answer changes nothing.
    github.teams.get(7)!.people = [102];
    github.fails = true;
    await sync();
    expect(await people("Platform")).toBe(2);
    const seen = async () => (await boss.call(directories.list, {})).items.find((d) => d.id === id)!;
    expect((await seen()).lastError).toBeTruthy();
    expect(JSON.stringify(await seen())).not.toContain("github-secret-token");
    github.fails = false;
    await sync();
    expect((await inGroup("Platform")).length).toBe(1);
    expect((await seen()).lastError).toBeNull();
    // A team that is gone takes its group along, and one that is renamed keeps it.
    github.teams.delete(8);
    github.teams.get(7)!.name = "Infrastructure";
    await sync();
    const names = (await boss.call(groups.list, {})).items.map((g) => g.name);
    expect(names).toContain("Infrastructure");
    expect(names).not.toContain("Design");
    expect(await people("Infrastructure")).toBe(1);
  });
});
