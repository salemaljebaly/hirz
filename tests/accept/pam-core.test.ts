import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { $ } from "bun";
import { type AccountBench, accountBench } from "../support/accounts";
import { ask } from "../support/customer";
import { join, refused } from "../support/server";

const { accounts, accountSessions, projects } = contract;
let bench: AccountBench;
beforeAll(async () => {
  bench = await accountBench();
}, 60_000);
afterAll(() => bench?.stop(), 60_000);

test("a person connects with a program of their own and never gets the credential", async () => {
  const { boss, project, server, nour, role } = bench;
  /** Everything that anybody was told, to look for the credential in it. */
  const heard: string[] = [];
  const made = await boss.call(accounts.create, {
    project,
    body: { name: "shop-db", kind: "postgresql", environment: "dev", path: "/db", settings: bench.database },
  });
  expect(made).toMatchObject({ health: "works", changes: "rotation", running: 0, mayStart: true });

  const { items } = await nour.call(accounts.list, { project });
  heard.push(JSON.stringify(items));
  expect(items).toMatchObject([{ name: "shop-db", mayStart: true, mayManage: false }]);
  expect(
    (
      await refused(
        nour.call(contract.secrets.get, {
          project,
          name: "POSTGRES_PASSWORD",
          query: { environment: "dev", path: "/db" },
        } as never),
      )
    ).code,
  ).toBe("not_allowed");

  const begun = await nour.call(accountSessions.start, { project, account: "shop-db", body: {} });
  heard.push(JSON.stringify(begun));
  const at = await bench.door(begun.token);
  expect(await ask(at, "select current_user as who, count(*)::int as orders from orders")).toEqual([
    { who: role, orders: 1 },
  ]);
  const psql = await $`psql -h ${at.host} -p ${at.port} -U me -d x -Atc ${"select id from orders"} -c ${"select 1/0"}`
    .quiet()
    .nothrow();
  expect(psql.stdout.toString().trim()).toBe("1");
  expect(psql.stderr.toString()).toContain("division by zero");
  heard.push(psql.stdout.toString(), psql.stderr.toString());

  const secret = await bench.password();
  // Not even when the database is asked to say it.
  heard.push(JSON.stringify(await ask(at, `select '${secret.slice(0, 10)}' || '${secret.slice(10)}' as it`)));
  expect(secret.length).toBeGreaterThan(20);
  heard.push(...bench.told);
  for (const text of heard) expect(text).not.toContain(secret);
  expect(server.logs.join("\n")).not.toContain(secret);
  expect(await nour.call(accountSessions.get, { project, session: begun.session.id })).toMatchObject({
    state: "active",
    mine: true,
    streams: 3,
  });
}, 60_000);

test("only whoever may start one gets a session, and only at the place where they may", async () => {
  const { boss, project, server, nour } = bench;
  const outsider = await join(server, boss, "Sami");
  await boss.call(projects.grant, {
    project,
    body: { principal: { kind: "user", id: outsider.person.id }, role: "viewer" },
  });
  // Whoever sees the names of secrets sees that an account is there, to ask for it. Where it leads stays hidden.
  const { items } = await outsider.call(accounts.list, { project });
  expect(items.map(({ name }) => name)).toContain("shop-db");
  for (const one of items) expect(one).toMatchObject({ settings: {}, user: null, mayStart: false, mayManage: false });
  expect((await refused(outsider.call(accountSessions.start, { project, account: "shop-db", body: {} }))).code).toBe(
    "not_allowed",
  );
  // Whoever may not read the credential may not point an account at it either: it could lead to a server of their own.
  expect(
    (
      await refused(
        nour.call(accounts.create, {
          project,
          body: { name: "mine", kind: "postgresql", environment: "dev", path: "/db", settings: bench.database },
        }),
      )
    ).code,
  ).toBe("not_allowed");
  expect(
    (
      await refused(
        boss.call(accounts.create, {
          project,
          body: {
            name: "wrong",
            kind: "postgresql",
            environment: "dev",
            path: "/db",
            settings: { ...bench.database, database: "nothing" },
          },
        }),
      )
    ).message,
  ).toContain("does not exist");
}, 60_000);
