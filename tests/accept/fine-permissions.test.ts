import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { sql } from "drizzle-orm";
import { join, owner, refused, type TestServer, testServer } from "../support/server";

// The property test against a slow, obvious evaluator is in packages/permissions.
let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
type Person = Awaited<ReturnType<typeof join>>;
const { secrets, projects, organizations } = contract;
const at = { project: "shop" };
beforeAll(async () => {
  server = await testServer();
  boss = await owner(server, "Boss");
  await boss.call(projects.create, { body: { name: "Shop" } });
  for (const path of ["/api", "/teams", "/teams/pay", "/teams/web"])
    for (const environment of ["dev", "prod"])
      await boss.call(contract.folders.create, { ...at, body: { environment, path } });
  await boss.call(secrets.createTag, { ...at, body: { name: "critical" } });
  for (const environment of ["dev", "prod"])
    for (const path of ["/", "/api", "/teams/pay", "/teams/web"])
      await boss.call(secrets.write, {
        ...at,
        body: {
          environment,
          path,
          secrets: [
            { name: "PLAIN", value: `plain of ${environment}${path}` },
            { name: "HOT", value: `hot of ${environment}${path}`, tags: ["critical"] },
          ],
        },
      });
}, 60_000);
afterAll(() => server.stop());

const grant = (to: Person, rules: object[], more = {}) =>
  boss.call(projects.grant, {
    ...at,
    body: { principal: { kind: "user", id: to.person.id }, rules: rules as never, ...more },
  });
const readable = async (who: Person) => {
  const found: string[] = [];
  for (const environment of ["dev", "prod"])
    for (const path of ["/", "/api", "/teams/pay", "/teams/web"]) {
      const { items } = await who
        .call(secrets.list, { ...at, query: { environment, path, reveal: true } })
        .catch(() => ({ items: [] }));
      for (const item of items) if (item.value !== null) found.push(`${environment}${path} ${item.name}`);
    }
  return found;
};
const see = { effect: "allow", actions: ["project.read", "secrets.list"] };

test("reading a name and reading its value are separate, on every door to a value", async () => {
  const names = await join(server, boss, "Names");
  await grant(names, [see]);
  const query = { environment: "dev", path: "/" };
  const { items } = await names.call(secrets.list, { ...at, query: { ...query, reveal: true } });
  expect(items.map((i) => [i.name, i.value])).toEqual([
    ["HOT", null],
    ["PLAIN", null],
  ]);
  const no = async (work: Promise<unknown>) => expect((await refused(work)).code).toBe("not_allowed");
  await no(names.call(secrets.get, { ...at, name: "PLAIN", query: { ...query, reveal: true } }));
  const { items: versions } = await names
    .call(secrets.versions, { ...at, name: "PLAIN", query: { ...query, reveal: true } })
    .catch(() => ({ items: [] }));
  expect(versions.every((v) => v.value === null)).toBe(true);
  // By guessing: a search by value must not say yes or no.
  const { items: guessed } = await names
    .call(secrets.search, { ...at, body: { value: "plain of dev/" } })
    .catch(() => ({ items: [] }));
  expect(guessed).toEqual([]);
  // The comparison shows that a value is there and not whether two are the same.
  const compared = JSON.stringify(await names.call(contract.folders.compare, { ...at, query: { path: "/" } }));
  expect(compared).not.toContain("plain of");
});

test("an allow by environment, path and tag, and a deny that wins over it", async () => {
  const kim = await join(server, boss, "Kim");
  await grant(kim, [
    see,
    { effect: "allow", actions: ["secrets.read"], environments: ["dev"], paths: ["/teams/**"] },
    { effect: "deny", actions: ["secrets.read"], tags: ["critical"] },
  ]);
  expect(await readable(kim)).toEqual(["dev/teams/pay PLAIN", "dev/teams/web PLAIN"]);
  // A second grant that allows everything does not lift the deny of the first.
  await grant(kim, [{ effect: "allow", actions: ["secrets.read"] }]);
  const all = await readable(kim);
  expect(all).toHaveLength(8);
  expect(all.some((name) => name.endsWith("HOT"))).toBe(false);
});

test("changing an attribute changes access on the next request", async () => {
  const sam = await join(server, boss, "Sam");
  await grant(sam, [see, { effect: "allow", actions: ["secrets.read"], paths: ["/teams/$" + "{team}"] }]);
  const { items } = await boss.call(organizations.members, { query: { search: "sam" } });
  const set = (attributes: Record<string, string>) =>
    boss.call(organizations.updateMember, { member: items[0]!.id, body: { attributes } });
  expect(await readable(sam)).toEqual([]);
  await set({ team: "pay" });
  expect(await readable(sam)).toEqual([
    "dev/teams/pay HOT",
    "dev/teams/pay PLAIN",
    "prod/teams/pay HOT",
    "prod/teams/pay PLAIN",
  ]);
  await set({ team: "web" });
  expect((await readable(sam))[0]).toBe("dev/teams/web HOT");
  await set({});
  expect(await readable(sam)).toEqual([]);
});

test("a temporary privilege stops at its minute without a restart or a job", async () => {
  const temp = await join(server, boss, "Temp");
  await grant(temp, [see]);
  const ends = Date.now() + 1_500;
  await grant(temp, [{ effect: "allow", actions: ["secrets.read"], environments: ["prod"] }], {
    expiresAt: new Date(ends).toISOString(),
    reason: "Look at the incident",
  });
  expect(await readable(temp)).toHaveLength(8);
  await Bun.sleep(Math.max(0, ends - Date.now()) + 50);
  expect(await readable(temp)).toEqual([]);
  // Nothing ran: the row is still there, and it is time alone that closed it.
  const { rows } = await server.database.system.execute<{ n: number }>(
    sql`select count(*)::int as n from grants where principal_id = ${temp.person.id} and expires_at < now()`,
  );
  expect(rows[0]!.n).toBe(1);
  await expect(
    grant(temp, [{ effect: "allow", actions: ["secrets.read"] }], {
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    }),
  ).rejects.toThrow("already");
});
