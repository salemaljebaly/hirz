import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { readRepository } from "../../apps/api/src/modules/scanning/read";
import { newSecret } from "../support/leak-story";
import { repository } from "../support/repository";
import { join, owner, refused, testServer } from "../support/server";
import { repositoryHosts } from "../support/services/repositories";
import { Road } from "../support/syncs";

// From the finding to a new credential in one screen: tests/browser/leaks.test.ts.
const { connections, leaks, projects, repositories, secrets } = contract;
const project = "shop";
const road = new Road();
const host = repositoryHosts.github();
const code = repository();
const [mailing, paying] = [newSecret(), newSecret()];
let server: Awaited<ReturnType<typeof testServer>>;
let boss: Awaited<ReturnType<typeof owner>>;
let watched: string;
type Person = Awaited<ReturnType<typeof join>>;

const write = (name: string, value: string, tags: string[] = []) =>
  boss.call(secrets.write, { project, body: { environment: "prod", secrets: [{ name, value, tags }] } });
const look = () => readRepository(server.services, { id: watched });
const found = async (who: Pick<Person, "call">) =>
  Object.fromEntries(
    (await who.call(leaks.list, { project, query: { state: "all" } })).items.map((one) => [one.path, one]),
  );
const grant = async (name: string, ...rules: object[]) => {
  const who = await join(server, boss, name);
  await boss.call(projects.grant, {
    project,
    body: { principal: { kind: "user", id: who.person.id }, rules: rules as never },
  });
  return who;
};
const allow = (...actions: string[]) => ({ effect: "allow", actions });

beforeAll(async () => {
  road.use({ routes: host.routes });
  server = await testServer({}, { send: road.send });
  boss = await owner(server, "Boss");
  await boss.call(projects.create, { body: { name: "Shop" } });
  await boss.call(secrets.createTag, { project, body: { name: "critical" } });
  await write("MAIL_TOKEN", mailing);
  await write("PAY_TOKEN", paying, ["critical"]);
  code.write("mail.env", `MAIL=${mailing}\n`);
  code.write("pay.env", `PAY=${paying}\n`);
  code.write("other.env", `OTHER=${newSecret()}\n`);
  code.commit("oops");
  host.add("42", "acme/shop", code);
  const [kind, settings] = host.connection;
  const { id: connection } = await boss.call(connections.create, { body: { kind, name: "Code", settings } });
  const { items } = await boss.call(repositories.add, { project, body: { connection, repositories: ["acme/shop"] } });
  watched = items[0]!.id;
  await look();
}, 60_000);
afterAll(async () => {
  await server?.stop();
  code.remove();
});

test("says which secret leaked only to those who may read that secret", async () => {
  const names = async (who: Pick<Person, "call">) =>
    Object.fromEntries(Object.entries(await found(who)).map(([path, { secret }]) => [path, secret?.name]));
  const none = { "mail.env": undefined, "pay.env": undefined, "other.env": undefined };
  expect(await names(boss)).toEqual({ ...none, "mail.env": "MAIL_TOKEN", "pay.env": "PAY_TOKEN" });
  // Whoever may push but not read could try values here until one is right.
  const sees = allow("project.read", "scanning.read");
  expect(await names(await grant("Watcher", sees))).toEqual(none);
  const reads = allow("secrets.list", "secrets.read");
  const most = await grant("Most", sees, reads, { effect: "deny", actions: ["secrets.read"], tags: ["critical"] });
  expect(await names(most)).toEqual({ ...none, "mail.env": "MAIL_TOKEN" });
});

test("lets only those who look after the scan decide, and nobody see it without the right", async () => {
  const { "other.env": other } = await found(boss);
  const reader = await grant("Reader", allow("project.read", "secrets.read"));
  expect((await refused(found(reader))).code).toBe("not_allowed");
  const watcher = await grant("Onlooker", allow("project.read", "scanning.read"));
  const close = (who: Pick<Person, "call">, leak: string, as: "changed" | "fine", note?: string) =>
    who.call(leaks.close, { project, leak, body: { as, note } });
  expect((await refused(close(watcher, other!.id, "fine"))).code).toBe("not_allowed");
  expect((await refused(watcher.call(repositories.remove, { project, repository: watched }))).code).toBe("not_allowed");

  expect(await close(boss, other!.id, "fine", "An example")).toMatchObject({
    ...{ state: "fine", closed: { by: "Boss", note: "An example" } },
  });
  expect((await refused(close(boss, other!.id, "fine"))).code).toBe("conflict");
  expect(await boss.call(leaks.reopen, { project, leak: other!.id })).toMatchObject({ state: "open", closed: null });
});

test("a secret that still has the leaked value is not called changed", async () => {
  const { "mail.env": mail } = await found(boss);
  const answer = await refused(boss.call(leaks.close, { project, leak: mail!.id, body: { as: "changed" } }));
  expect(answer.code).toBe("conflict");
  expect(answer.message).toContain("MAIL_TOKEN still has the leaked value");
  await write("MAIL_TOKEN", newSecret());
  expect((await found(boss))["mail.env"]).toMatchObject({ state: "changed" });
});

test("the same value in a later commit is a finding again, and one that was dealt with stays so", async () => {
  const { "other.env": other } = await found(boss);
  await boss.call(leaks.close, { project, leak: other!.id, body: { as: "fine" } });
  code.write("README.md", "hello\n");
  code.write("again.env", `KEY=${newSecret()}\n`);
  code.commit("later");
  await boss.call(repositories.look, { project, repository: watched });
  await look();
  const now = await found(boss);
  expect(now["other.env"]).toMatchObject({ state: "fine", id: other!.id });
  expect(now["again.env"]).toMatchObject({ state: "open" });
});
