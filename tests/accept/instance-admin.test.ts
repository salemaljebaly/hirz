import { afterAll, beforeAll, expect, test } from "bun:test";
import { environment } from "@hirz/config";
import { contract, type Route } from "@hirz/contracts";
import { sql } from "drizzle-orm";
import { cleanUp } from "../../apps/api/src/modules/cleanup";
import { plant } from "../support/canaries";
import { secure } from "../support/second-factor";
import { type Client, join, owner, refused, type TestServer, testServer } from "../support/server";

const { server: administration, organizations } = contract;
let server: TestServer;
/** Made the first account of the server. */
let runs: Client;
beforeAll(async () => {
  server = await testServer();
  runs = server.client();
  await runs.signUp("First");
  await secure(runs);
}, 60_000);
afterAll(() => server.stop());

const listed = async (search: string) =>
  (await runs.call(administration.organizations, { query: { search } })).items[0]!;
/** An organisation of somebody else, with a secret in it. */
async function company(name: string) {
  const boss = await owner(server, name);
  const project = await boss.call(contract.projects.create, { body: { name: plant(`Plan of ${name}`) } });
  const [secretName, value] = [plant(`KEY_OF_${name.toUpperCase()}`), plant(`value of ${name}`)];
  await boss.call(contract.secrets.write, {
    project: project.slug,
    body: { environment: "dev", secrets: [{ name: secretName, value }] },
  });
  const { organization } = await boss.call(organizations.session);
  return Object.assign(boss, { org: organization!, project, secretName, value, company: name });
}

test("the first account runs the server, and nobody else does", async () => {
  expect((await runs.call(organizations.session)).administrator).toBe(true);
  const other = await owner(server, "Someone");
  expect((await other.call(organizations.session)).administrator).toBe(false);
  for (const route of Object.values(administration))
    expect(
      (await refused(other.call(route as Route, { organization: other.person.id, person: other.person.id } as never)))
        .status,
    ).toBe(404);
  const { token } = await other.call(contract.tokens.create, { body: { name: "mine" } });
  expect((await refused(Object.assign(server.client(), { token }).call(administration.overview))).status).toBe(404);
});

test("whoever runs the server manages organisations and sees neither secrets nor their names", async () => {
  const acme = await company("Acme");
  const said: string[] = [];
  const call = async <R extends Route>(route: R, input = {}) => {
    const answer = await runs.call(route, input as never);
    said.push(JSON.stringify(answer));
    return answer;
  };
  await call(administration.overview);
  const found = await listed("Acme");
  expect(found).toMatchObject({ members: 1, projects: 1, secrets: 1, state: "open" });
  await call(administration.organizations);
  await call(administration.people);
  await call(administration.suspendOrganization, { organization: found.id, body: { reason: "The bill is open" } });
  await call(administration.openOrganization, { organization: found.id });
  await call(administration.events);
  for (const hidden of [acme.secretName, acme.value, acme.project.name, acme.project.slug])
    expect(said.join("\n")).not.toContain(hidden);

  // Every other route of the API, tried on what belongs to them.
  const ids = { organization: found.id, project: acme.project.id, member: acme.person.id };
  for (const [group, routes] of Object.entries(contract)) {
    if (group === "server") continue;
    for (const [name, route] of Object.entries(routes) as [string, Route][]) {
      if (route.access === "public" || !/\{(organization|project)\}/.test(route.path)) continue;
      const params = Object.fromEntries(
        [...route.path.matchAll(/\{(\w+)\}/g)].map(([, p]) => [p, crypto.randomUUID()]),
      );
      const response = await runs.fetch(
        route.path.replace(/\{(\w+)\}/g, (_, p: string) => ({ ...params, ...ids })[p]!),
        { method: route.method, ...(route.body && { body: {} }) },
      );
      expect({ route: `${group}.${name}`, refused: response.status >= 400 }).toEqual({
        route: `${group}.${name}`,
        refused: true,
      });
      expect(await response.text()).not.toContain(acme.value);
    }
  }
  // What was done to them stands in their own audit log.
  const { items } = await acme.call(contract.audit.list, { query: { action: "server.suspendOrganization" } });
  expect(items[0]).toMatchObject({ action: "server.suspendOrganization", target: "Acme Ltd" });
});

test("a change on the server needs a second factor", async () => {
  const { id } = await listed("Acme");
  const deputy = server.client();
  const person = await deputy.signUp("Deputy");
  await runs.call(administration.updatePerson, { person: person.id, body: { administrator: true } });
  await deputy.call(administration.overview);
  expect((await refused(deputy.call(administration.openOrganization, { organization: id }))).code).toBe(
    "second_factor_needed",
  );
  await secure(deputy);
  await deputy.call(administration.openOrganization, { organization: id });
  await runs.call(administration.updatePerson, { person: person.id, body: { administrator: false } });
  expect((await refused(deputy.call(administration.overview))).status).toBe(404);
});

test("nobody gets into a suspended organisation, by any door, until it is opened", async () => {
  const beta = await company("Beta");
  const { token } = await beta.call(contract.tokens.create, { body: { name: "laptop" } });
  const machine = Object.assign(server.client(), { token });
  const share = await beta.call(contract.shares.create, {
    body: { kind: "send", content: Buffer.from("sealed").toString("base64url"), minutes: 60, views: 5 },
  });
  await runs.call(administration.suspendOrganization, { organization: beta.org.id, body: { reason: "Not paid" } });
  for (const who of [beta, machine]) {
    const no = await refused(who.call(contract.projects.list));
    expect(no).toMatchObject({ status: 403, code: "organization_stopped" });
    expect(no.message).toContain("Not paid");
  }
  expect((await refused(server.client().call(contract.shares.peek, { share: share.id }))).status).toBe(404);
  expect(await beta.call(organizations.session)).toMatchObject({
    organization: null,
    stopped: { name: "Beta Ltd", state: "suspended" },
  });
  expect((await beta.call(organizations.list)).items[0]).toMatchObject({ state: "suspended", reason: "Not paid" });
  expect((await refused(beta.call(organizations.reopen, { organization: beta.org.id }))).status).toBe(403);
  await runs.call(administration.openOrganization, { organization: beta.org.id });
  await machine.call(contract.projects.list);
});

test("an owner closes an organisation and has thirty days to change their mind", async () => {
  const gamma = await company("Gamma");
  const member = await join(server, gamma, "Helper", "admin");
  expect((await refused(member.call(organizations.close, { body: { name: "Gamma Ltd" } }))).status).toBe(403);
  expect((await refused(gamma.call(organizations.close, { body: { name: "gama ltd" } }))).code).toBe("invalid_request");
  await gamma.call(organizations.close, { body: { name: "Gamma Ltd" } });
  expect((await refused(member.call(contract.projects.list))).code).toBe("organization_stopped");
  expect((await refused(member.call(organizations.reopen, { organization: gamma.org.id }))).status).toBe(404);
  await gamma.call(organizations.reopen, { organization: gamma.org.id });
  await gamma.call(contract.projects.list);

  await gamma.call(organizations.close, { body: { name: "Gamma Ltd" } });
  await cleanUp(server.services);
  expect((await listed("Gamma")).state).toBe("closed");
  await server.services.system.execute(
    sql`update organizations set state_since = now() - interval '31 days' where id = ${gamma.org.id}`,
  );
  await cleanUp(server.services);
  expect(await listed("Gamma")).toBeUndefined();
  const { rows } = await server.services.system.execute<{ n: number }>(
    sql`select (select count(*) from secrets where org_id = ${gamma.org.id}) + (select count(*) from organization_keys where org_id = ${gamma.org.id}) as n`,
  );
  expect(Number(rows[0]!.n)).toBe(0);
});

test("an organisation is made for somebody, who comes in as its owner by invitation", async () => {
  const email = `boss-${crypto.randomUUID().slice(0, 8)}@example.com`;
  const { organization, link } = await runs.call(administration.makeOrganization, {
    body: { name: "Delta", owner: email },
  });
  expect((await refused(runs.call(organizations.enter, { organization: organization.id }))).status).toBe(404);
  const boss = server.client();
  await boss.signUp("Boss", email);
  await boss.call(organizations.acceptInvitation, { body: { token: link.split("#")[1]! } });
  expect((await boss.call(organizations.session)).actions).toContain("organization.delete");
});

test("a blocked person is out of every organisation at once, and in again when it ends", async () => {
  const eve = await company("Eve");
  const { token } = await eve.call(contract.tokens.create, { body: { name: "laptop" } });
  const machine = Object.assign(server.client(), { token });
  const { person } = eve;
  await runs.call(administration.updatePerson, { person: person.id, body: { blocked: true } });
  expect((await refused(eve.call(contract.projects.list))).status).toBe(401);
  expect((await refused(machine.call(contract.projects.list))).status).toBe(401);
  const back = server.client();
  const no = await back.signIn(person.email, person.password);
  expect(no.status).toBe(403);
  expect((await no.json()).code).toBe("BLOCKED");
  expect((await runs.call(administration.people, { query: { blocked: true } })).items.map((p) => p.id)).toEqual([
    person.id,
  ]);
  await runs.call(administration.updatePerson, { person: person.id, body: { blocked: false } });
  expect((await back.signIn(person.email, person.password)).status).toBe(200);
  await machine.call(contract.projects.list);
});

test("those who run the server cannot lock themselves out, and a command on the server lets somebody in again", async () => {
  const me = (await runs.call(administration.people, { query: { administrators: true } })).items[0]!;
  expect(
    (await refused(runs.call(administration.updatePerson, { person: me.id, body: { administrator: false } }))).code,
  ).toBe("protected");
  const helper = server.client();
  const person = await helper.signUp("Helper");
  const run = (...words: string[]) => {
    const { stdout, stderr, exitCode } = Bun.spawnSync(["bun", "apps/api/src/administrators.ts", ...words], {
      env: { ...environment(), DATABASE_URL: server.services.settings.DATABASE_URL },
    });
    return { text: `${stdout}${stderr}`, exitCode };
  };
  expect(run("add", person.email)).toMatchObject({ exitCode: 0 });
  expect((await helper.call(organizations.session)).administrator).toBe(true);
  expect(run("list").text).toContain(person.email);
  expect(run("remove", person.email).exitCode).toBe(0);
  expect((await helper.call(organizations.session)).administrator).toBe(false);
  expect(run("remove", me.email)).toMatchObject({ exitCode: 1 });
  expect(run("add", "nobody@example.com")).toMatchObject({ exitCode: 1 });
});
