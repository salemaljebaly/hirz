import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { foundAccounts } from "@hirz/db";
import { $, SQL } from "bun";
import { eq } from "drizzle-orm";
import { dueAccountSearches, runAccountSearch } from "../../apps/api/src/modules/accounts/searches";
import { accountRoom } from "../support/accounts";
import { directory } from "../support/emulators";
import { linuxServer, windowsDomain } from "../support/office";
import { join, owner, type TestServer, testServer } from "../support/server";

const { accountSearches, connections, projects, folders } = contract;
let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
let project: string;
const stops: (() => Promise<unknown>)[] = [];
beforeAll(async () => {
  server = await testServer({ HIRZ_ALLOW_PRIVATE_TARGETS: "true" });
  boss = await owner(server, "Boss");
  project = (await boss.call(projects.create, { body: { name: "Shop" } })).slug;
}, 60_000);
afterAll(() => Promise.all([server?.stop(), ...stops.map((stop) => stop())]), 60_000);

/** Searches there, and says who was found, by name. */
async function searchAt(kind: string, settings: Record<string, unknown>, name = kind) {
  const connection = await boss.call(connections.create, { body: { kind: kind as never, name, settings } });
  const search = await boss.call(accountSearches.create, { project, body: { name, connection: connection.id } });
  expect(search.state).toBe("new");
  const found = async (query: object = {}) => {
    const all: Awaited<ReturnType<typeof page>>["items"] = [];
    const page = (after?: string) =>
      boss.call(accountSearches.found, {
        ...{ project, search: search.id },
        query: { ...query, limit: 50, ...(after && { after }) } as never,
      });
    for (let after: string | undefined, first = true; first || after; first = false) {
      const { items, next } = await page(after);
      all.push(...items);
      after = next ?? undefined;
    }
    return Object.fromEntries(all.map((one) => [one.name, one]));
  };
  const again = async () => {
    await boss.call(accountSearches.run, { project, search: search.id });
    await runAccountSearch(server.services, { id: search.id });
    return (await boss.call(accountSearches.list, { project })).items.find(({ id }) => id === search.id)!;
  };
  await runAccountSearch(server.services, { id: search.id });
  const { items } = await boss.call(accountSearches.list, { project });
  return { state: items.find(({ id }) => id === search.id)!, found, again, id: search.id };
}
const today = expect.stringMatching(new RegExp(`^${new Date().toISOString().slice(0, 10)}`));

test("a domain of Windows: every account, who is mighty, and which ones programs use", async () => {
  const domain = await windowsDomain();
  stops.push(domain.stop);
  const { user, tool, change, root } = domain;
  await tool("ou", "create", "OU=Sales\\, Tripoli");
  await user("lina", "--given-name=Lina");
  await user("sami", "--userou=OU=Sales\\, Tripoli");
  await user("nested");
  await user("svc-backup");
  await user("web");
  await user("left");
  await user("expired");
  await user("forever");
  await tool("spn", "add", "HTTP/shop.corp.test", "web");
  await tool("user", "disable", "left");
  await tool("user", "setexpiry", "forever", "--noexpiry");
  await change(`CN=expired,CN=Users,${root}`, "replace: accountExpires\naccountExpires: 130000000000000000");
  // Administrators by a group in a group, one of which is in a circle.
  for (const group of ["Keepers", "Inner"]) await tool("group", "add", group);
  await tool("group", "addmembers", "Domain Admins", "Keepers");
  await tool("group", "addmembers", "Keepers", "Inner");
  await tool("group", "addmembers", "Inner", "nested");
  // More than one page.
  const many = Array.from({ length: 620 }, (_, i) => `many-${i}`);
  const ldif = many
    .map(
      (name) =>
        `dn: CN=${name},CN=Users,${root}\nchangetype: add\nobjectClass: user\nsAMAccountName: ${name}\nuserAccountControl: 514\n`,
    )
    .join("\n");
  await $`docker exec -i ${domain.id} ldbmodify -H /var/lib/samba/private/sam.ldb < ${new Response(ldif)}`.quiet();

  const { state, found } = await searchAt("ldap", domain.settings);
  const planted = ["lina", "sami", "nested", "svc-backup", "web", "left", "expired", "forever", ...many];
  expect(state).toMatchObject({ state: "done", problem: null, found: planted.length + 3 });
  const all = await found();
  expect(Object.keys(all).sort()).toEqual([...planted, "Administrator", "Guest", "krbtgt"].sort());
  expect(all.lina).toMatchObject({ about: `CN=Users,${root}`, strong: false, enabled: true, service: false });
  expect(all.lina!.changedAt).toEqual(today);
  expect(all.sami!.about).toBe(`OU=Sales\\, Tripoli,${root}`);
  const those = (which: "strong" | "service", is = true) =>
    planted.filter((name) => all[name]![which] === is && !name.startsWith("many")).sort();
  expect(those("strong")).toEqual(["nested"]);
  expect(all.Administrator).toMatchObject({ strong: true, enabled: true });
  expect(those("service")).toEqual(["forever", "svc-backup", "web"]);
  expect(planted.filter((name) => !all[name]!.enabled).length).toBe(many.length + 2);
  expect(Object.keys(await found({ strong: "true" })).sort()).toEqual(["Administrator", "nested"]);
  expect(Object.keys(await found({ search: "TRIPOLI" }))).toEqual(["sami"]);
}, 240_000);

test("OpenLDAP: people, and those of programs", async () => {
  const there = await directory();
  stops.push(there.stop);
  await there.load(`dn: cn=svc-mail,dc=example,dc=org
objectClass: organizationalRole
objectClass: simpleSecurityObject
cn: svc-mail
userPassword: x

dn: cn=admins,dc=example,dc=org
objectClass: groupOfNames
cn: admins
member: cn=svc-mail,dc=example,dc=org
`);
  const { state, found } = await searchAt(
    "ldap",
    { url: `ldap://${there.address}`, bindDn: "cn=admin,dc=example,dc=org", password: "directory-admin-password" },
    "open",
  );
  expect(state).toMatchObject({ state: "done", problem: null });
  const all = await found();
  expect(all["svc-mail"]).toMatchObject({ about: "dc=example,dc=org", strong: true, enabled: true, service: true });
}, 120_000);

test("PostgreSQL and MySQL: those who may sign in", async () => {
  const pg = new SQL("postgres://postgres:postgres@127.0.0.1:54329/postgres", { max: 1 });
  const my = new SQL({
    ...{ adapter: "mysql", hostname: "127.0.0.1", port: 33306, username: "root", password: "correct-horse-1" },
    ...{ max: 1, allowPublicKeyRetrieval: true },
  } as never);
  const mark = `d${crypto.randomUUID().slice(0, 6)}`;
  const [plain, mighty, over, group] = ["plain", "mighty", "over", "group"].map((one) => `${mark}_${one}`);
  await pg.unsafe(`create role ${group}; create role ${plain} login password 'x' in role ${group};
    create role ${mighty} login createrole; create role ${over} login valid until '2020-01-01'`);
  for (const text of [
    `create user ${plain} identified by 'Some-password-1'`,
    `create user ${mighty}@'10.0.0.%' identified by 'Some-password-1'`,
    `grant create user on *.* to ${mighty}@'10.0.0.%'`,
    `create user ${over} identified by 'Some-password-1' account lock`,
  ])
    await my.unsafe(text);
  stops.push(async () => {
    await pg.unsafe(`drop role ${plain}, ${mighty}, ${over}, ${group}`);
    await my.unsafe(`drop user ${plain}, ${mighty}@'10.0.0.%', ${over}`);
    await Promise.all([pg.close(), my.close()]);
  });

  const inPg = await searchAt("postgresql", {
    ...{ host: "127.0.0.1", port: 54329, user: "postgres", password: "postgres", database: "postgres", tls: "off" },
  });
  const those = await inPg.found({ search: mark });
  expect(Object.keys(those).sort()).toEqual([plain!, mighty!, over!].sort());
  expect(those[plain!]).toMatchObject({ about: group, strong: false, enabled: true });
  expect([those[mighty!]!.strong, those[over!]!.enabled]).toEqual([true, false]);
  expect((await inPg.found({ search: "postgres" })).postgres).toMatchObject({ strong: true, usedAt: today });

  const inMy = await searchAt("mysql", {
    ...{ host: "127.0.0.1", port: 33306, user: "root", password: "correct-horse-1", tls: "trust" },
  });
  const others = await inMy.found({ search: mark });
  expect(Object.keys(others).sort()).toEqual([plain!, mighty!, over!].sort());
  expect(others[mighty!]).toMatchObject({ about: "10.0.0.%", strong: true, enabled: true, changedAt: today });
  expect(others[over!]).toMatchObject({ strong: false, enabled: false });

  // One that is an account here already is shown as such, and one that is gone stays for a while.
  await boss.call(folders.create, { project, body: { environment: "dev", path: "/found" } });
  const room = accountRoom({ boss, project, server }, "/found");
  await room.write({ PASSWORD: "postgres" });
  const login = { host: "127.0.0.1", port: 54329, database: "postgres", tls: "off" };
  const { id } = await room.add("main", "postgresql", {
    ...{ ...login, username: "postgres", password: room.source("PASSWORD") },
  });
  expect((await inPg.found({ search: "postgres" })).postgres!.account).toEqual({ id, name: "main" });
  await pg.unsafe(`drop role ${over}; create role ${over}2 login superuser`);
  stops.unshift(async () => void (await pg.unsafe(`create role ${over}; drop role ${over}2`)));
  await inPg.again();
  const now = await inPg.found({ search: mark });
  expect(now[over!]!.goneAt).toEqual(today);
  expect(now[`${over}2`]).toMatchObject({ strong: true, goneAt: null });
  // Whoever turns up later is news.
  const { items } = await boss.call(contract.notices.list, { query: {} });
  expect(items.filter(({ kind }) => kind === "accounts-found")).toMatchObject([{ data: { count: "1" } }]);
}, 120_000);

test("Linux: everybody who could sign in, and none of those that a system brings", async () => {
  const linux = await linuxServer();
  stops.push(linux.stop);
  const plant = `useradd -m -s /bin/bash lina; useradd -m -s /bin/bash -G sudo mighty; useradd -m -s /bin/bash locked
    echo 'lina:x
locked:y' | chpasswd; usermod -L locked; useradd -m -s /usr/sbin/nologin files; useradd -r -s /bin/sh backup-job
    useradd -o -u 0 -g 0 -s /bin/bash second-root; useradd -m -s /bin/bash -e 2020-01-01 over`;
  await linux.run("sh", "-c", plant);
  await linux.signIn("keeper");
  const { state, found } = await searchAt("ssh", linux.settings);
  expect(state).toMatchObject({ state: "done", problem: null });
  const all = await found();
  const names = ["root", "ubuntu", "keeper", "lina", "mighty", "locked", "files", "backup-job", "second-root", "over"];
  expect(Object.keys(all).sort()).toEqual([...names].sort());
  const those = (field: "strong" | "enabled" | "service") => names.filter((name) => all[name]![field]).sort();
  expect(those("strong")).toEqual(["mighty", "root", "second-root", "ubuntu"]);
  expect(those("service")).toEqual(["backup-job"]);
  expect(names.filter((name) => !all[name]!.enabled).sort()).toEqual(["files", "locked", "over"]);
  expect(all.keeper).toMatchObject({ about: "Looks after it", changedAt: today, usedAt: today });
}, 240_000);

test("only for those who look after accounts, by itself every few days, and what fails says why", async () => {
  const lina = await join(server, boss, "Lina", "member");
  await boss.call(projects.grant, {
    project,
    body: { principal: { kind: "user", id: lina.person.id }, role: "developer" },
  });
  await expect(lina.call(accountSearches.list, { project })).rejects.toMatchObject({ code: "not_allowed" });
  const { items } = await boss.call(accountSearches.list, { project });
  const mine = items.find(({ name }) => name === "ssh")!;
  const sent: string[] = [];
  const { system } = server.services;
  const jobs = {
    ...server.services.jobs,
    send: async (_: unknown, name: string, data: { id: string }) => void sent.push(`${name} ${data.id}`),
  };
  await dueAccountSearches({ ...server.services, system, jobs: jobs as never });
  expect(sent).toEqual([]);
  await server.database.admin(`update account_searches set next_look_at = now() where id = '${mine.id}'`);
  await dueAccountSearches({ ...server.services, system, jobs: jobs as never });
  expect(sent).toEqual([`accounts.search ${mine.id}`]);
  // The server is gone.
  await stops.pop()!();
  await runAccountSearch(server.services, { id: mine.id });
  const after = (await boss.call(accountSearches.list, { project })).items.find(({ id }) => id === mine.id)!;
  expect(after).toMatchObject({ state: "failing", found: 10, problem: "The server cannot be reached." });
  await boss.call(accountSearches.delete, { project, search: mine.id });
  const left = await server.services.system.$count(foundAccounts, eq(foundAccounts.searchId, mine.id));
  expect(left).toBe(0);
}, 60_000);
