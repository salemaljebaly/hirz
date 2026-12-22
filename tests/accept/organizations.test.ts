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

const { organizations } = contract;
const memberOf = async (who: { person: { id: string } }) =>
  (await me.call(organizations.members, {})).items.find((m) => m.userId === who.person.id)!;

test("a removed member loses access on the next request", async () => {
  const other = await join(server, me, "Other");
  const { token } = await other.call(contract.tokens.create, { body: { name: "laptop" } });
  const machine = Object.assign(server.client(), { token });
  await other.call(contract.projects.list);
  await machine.call(contract.projects.list);
  await me.call(organizations.removeMember, { member: (await memberOf(other)).id });
  expect((await refused(other.call(contract.projects.list))).status).toBe(403);
  expect((await refused(machine.call(contract.projects.list))).status).toBe(401);
  expect((await other.call(organizations.list)).items).toEqual([]);
});

test("a suspended member is out, and in again when it ends", async () => {
  const other = await join(server, me, "Paused");
  const { id } = await memberOf(other);
  await me.call(organizations.updateMember, { member: id, body: { suspended: true } });
  expect((await refused(other.call(contract.projects.list))).status).toBe(403);
  await me.call(organizations.updateMember, { member: id, body: { suspended: false } });
  await other.call(contract.projects.list);
});

test("the last owner cannot leave or be removed, even when two owners go at the same instant", async () => {
  const own = await memberOf(me);
  expect((await refused(me.call(organizations.removeMember, { member: own.id }))).code).toBe("protected");
  expect((await refused(me.call(organizations.updateMember, { member: own.id, body: { role: "member" } }))).code).toBe(
    "protected",
  );
  expect((await refused(me.call(organizations.updateMember, { member: own.id, body: { suspended: true } }))).code).toBe(
    "protected",
  );
  const second = await join(server, me, "Second", "owner");
  const theirs = await memberOf(second);
  const both = await Promise.allSettled([
    me.call(organizations.removeMember, { member: theirs.id }),
    second.call(organizations.removeMember, { member: own.id }),
  ]);
  expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const { rows } = await server.database.system.execute<{ n: number }>(
    "select count(*)::int as n from members where role = 'owner'" as never,
  );
  expect(rows[0]!.n).toBe(1);
  me = both[0]!.status === "fulfilled" ? me : Object.assign(second, { organization: me.organization });
});

test("an invitation works once, for its own email address, and only while it is open", async () => {
  const guest = server.client();
  const person = await guest.signUp("Guest");
  const invite = await me.call(organizations.invite, { body: { email: person.email } });
  const token = invite.link.split("#")[1]!;
  const thief = server.client();
  await thief.signUp("Thief");
  expect((await refused(thief.call(organizations.acceptInvitation, { body: { token } }))).status).toBe(403);
  await guest.call(organizations.acceptInvitation, { body: { token } });
  expect((await refused(guest.call(organizations.acceptInvitation, { body: { token } }))).status).toBe(404);
  const another = await me.call(organizations.invite, { body: { email: "late@example.com" } });
  await me.call(organizations.cancelInvitation, { invitation: another.id });
  expect((await me.call(organizations.invitations)).items).toEqual([]);
});

test("an administrator cannot make themselves or somebody else an owner", async () => {
  const admin = await join(server, me, "Admin", "admin");
  const own = await memberOf(admin);
  expect(
    (await refused(admin.call(organizations.updateMember, { member: own.id, body: { role: "owner" } }))).status,
  ).toBe(403);
  expect(
    (await refused(admin.call(organizations.invite, { body: { email: "x@example.com", role: "owner" } }))).status,
  ).toBe(403);
  const boss = (await me.call(organizations.members, {})).items.find((m) => m.role === "owner")!;
  expect((await refused(admin.call(organizations.removeMember, { member: boss.id }))).status).toBe(403);
});

test("switching organisations changes what the next request sees", async () => {
  await me.call(contract.projects.create, { body: { name: "First" } });
  const second = await me.call(organizations.create, { body: { name: "Second place" } });
  expect((await me.call(contract.projects.list)).items).toEqual([]);
  const other = await owner(server, "Stranger");
  expect((await refused(other.call(organizations.enter, { organization: second.id }))).status).toBe(404);
  const first = (await me.call(organizations.list)).items.find((o) => o.id !== second.id)!;
  await me.call(organizations.enter, { organization: first.id });
  expect((await me.call(contract.projects.list)).items.map((p) => p.name)).toEqual(["First"]);
});

export type { Client };
