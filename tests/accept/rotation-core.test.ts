import { afterAll, beforeAll, expect, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { contract } from "@hirz/contracts";
import { rotations } from "@hirz/db";
import { eq, sql } from "drizzle-orm";
import { Client as Pg, Pool } from "pg";
import { cleanUp } from "../../apps/api/src/modules/cleanup";
import { dueRotations, openHeld, runRotation } from "../../apps/api/src/modules/rotations/engine";
import { ask, customerBench, fails } from "../support/customer";
import { join, refused } from "../support/server";
import { credentialServices, type KeyService } from "../support/services/credentials";

const { rotations: routes, secrets, connections, events, notices } = contract;
let bench: Awaited<ReturnType<typeof customerBench>>;
let count = 0;
let keys: KeyService;
let keysConnection: string;
beforeAll(async () => {
  bench = await customerBench();
  keys = credentialServices.fireworks();
  bench.road.use(keys);
  const [kind, settings] = keys.connection;
  keysConnection = (await bench.boss.call(connections.create, { body: { kind, name: "Fireworks", settings } })).id;
}, 60_000);
const roles: string[] = [];
afterAll(async () => {
  await bench?.stop();
  for (const role of roles) await ask(bench.shop.url.replace(/[^/]*$/, "postgres"), `drop role if exists ${role}`);
});

const run = (id: string) => runRotation(bench.server.services, { id });
const get = (id: string) => bench.boss.call(routes.get, { project: bench.project, rotation: id });
const set = (id: string, what: Partial<typeof rotations.$inferInsert>) =>
  bench.server.database.system.update(rotations).set(what).where(eq(rotations.id, id));
const rowOf = async (id: string) =>
  (await bench.server.database.system.select().from(rotations).where(eq(rotations.id, id)))[0]!;
const over = (id: string) => set(id, { oldEndsAt: new Date(Date.now() - 1) });

async function accounts(count_ = 2) {
  const tag = crypto.randomUUID().slice(0, 8);
  const names = ["a", "b"].slice(0, count_).map((name) => `app_${tag}_${name}`);
  roles.push(...names);
  for (const name of names) await ask(bench.shop.url, `create role ${name} login password 'typed-by-hand'`);
  return names;
}
const folder = async () => {
  const path = `/r${++count}`;
  await bench.boss.call(contract.folders.create, { project: bench.project, body: { environment: "dev", path } });
  return path;
};
const make = async (body: object = {}) => {
  const path = await folder();
  const made = await bench.boss.call(routes.create, {
    project: bench.project,
    body: {
      name: `Rotation ${count}`,
      kind: "postgres-credentials",
      connection: bench.connection.id,
      environment: "dev",
      path,
      settings: {},
      ...body,
    },
  });
  return { ...made, path };
};
const read = async (path: string) => {
  const { items } = await bench.boss.call(secrets.list, {
    project: bench.project,
    query: { environment: "dev", path, reveal: "true" },
  });
  return Object.fromEntries(items.map((item) => [item.name, item.value ?? ""]));
};
const login = (user: string, password: string) =>
  ask({ host: bench.shop.host, port: bench.shop.port, database: bench.shop.database, user, password }, "select 1");
const works = async (path: string) => {
  const { POSTGRES_USER = "", POSTGRES_PASSWORD = "" } = await read(path);
  await login(POSTGRES_USER, POSTGRES_PASSWORD);
  return { user: POSTGRES_USER, password: POSTGRES_PASSWORD };
};

test("two accounts take turns, both work in the overlap, and the old password ends after it", async () => {
  const [a, b] = (await accounts()) as [string, string];
  const { id, path, state, gap, names } = await make({ settings: { accounts: [a, b] } });
  expect({ state, gap, names }).toEqual({
    state: "new",
    gap: false,
    names: { username: "POSTGRES_USER", password: "POSTGRES_PASSWORD" },
  });
  await run(id);
  const first = await works(path);
  // The one that was in use stays as it is until the overlap is over.
  expect(first.user).toBe(b);
  await login(a, "typed-by-hand");
  expect(await get(id)).toMatchObject({ state: "overlap", count: 1, problem: null });
  expect((await refused(bench.boss.call(routes.rotate, { project: bench.project, rotation: id, body: {} }))).code).toBe(
    "conflict",
  );
  await run(id);
  await login(a, "typed-by-hand");
  await over(id);
  await run(id);
  expect(await fails(login(a, "typed-by-hand"))).toContain("authentication failed");
  expect(await get(id)).toMatchObject({ state: "ready", oldEndsAt: null });

  await bench.boss.call(routes.rotate, { project: bench.project, rotation: id, body: {} });
  await run(id);
  const second = await works(path);
  expect(second.user).toBe(a);
  await login(first.user, first.password);
  await over(id);
  await run(id);
  expect(await fails(login(first.user, first.password))).toContain("authentication failed");
  await works(path);

  const { items } = await bench.boss.call(routes.runs, { project: bench.project, rotation: id });
  expect(items.map(({ result, by }) => `${result} ${by}`)).toEqual([
    "retired The schedule",
    "rotated Boss",
    "retired The schedule",
    "rotated Boss",
  ]);
  const { items: told } = await bench.boss.call(events.list, {
    project: bench.project,
    query: { kinds: "rotation.done" },
  });
  expect(told.at(-1)!.data).toMatchObject({ id, names: ["POSTGRES_USER", "POSTGRES_PASSWORD"] });
  expect(JSON.stringify(told)).not.toContain(second.password);
});

test("a reader never meets a credential that fails, through 50 rotations", async () => {
  const { id, path } = await make({ settings: { accounts: await accounts() }, overlap: 0 });
  await set(id, { overlap: 1 });
  await run(id);
  let going = true;
  let [good, bad] = [0, 0];
  const reader = async () => {
    while (going) {
      const { POSTGRES_USER = "", POSTGRES_PASSWORD = "" } = await read(path);
      await login(POSTGRES_USER, POSTGRES_PASSWORD).then(
        () => good++,
        () => bad++,
      );
    }
  };
  const readers = [reader(), reader()];
  for (let i = 0; i < 50; i++) {
    // Whoever has read just before has this long to sign in.
    await Bun.sleep(100);
    await over(id);
    await set(id, { askedBy: "Test" });
    await run(id);
  }
  going = false;
  await Promise.all(readers);
  expect((await get(id)).count).toBe(51);
  expect(bad).toBe(0);
  expect(good).toBeGreaterThan(100);
}, 60_000);

test("only the end of an old key is waited for, and one that leaked ends at once", async () => {
  const { id, path } = await make({
    kind: "fireworks-api-key",
    connection: keysConnection,
    settings: { user: "robot" },
  });
  await run(id);
  const { FIREWORKS_API_KEY: first = "" } = await read(path);
  expect(keys.works({ apiKey: first })).toBe(true);
  expect(await get(id)).toMatchObject({ state: "ready", oldEndsAt: null });
  const rotate = (cut: boolean) =>
    bench.boss.call(routes.rotate, { project: bench.project, rotation: id, body: { cut } });
  await rotate(false);
  await run(id);
  const { FIREWORKS_API_KEY: second = "" } = await read(path);
  expect([first, second].map((apiKey) => keys.works({ apiKey }))).toEqual([true, true]);
  await rotate(true);
  await run(id);
  const { FIREWORKS_API_KEY: third = "" } = await read(path);
  expect([first, second, third].map((apiKey) => keys.works({ apiKey }))).toEqual([false, false, true]);
  expect(await get(id)).toMatchObject({ state: "ready", count: 3 });
  expect(keys.count()).toBe(1);
  await bench.boss.call(routes.delete, { project: bench.project, rotation: id });
  await run(id);
  expect(keys.works({ apiKey: third })).toBe(true);
});

test("an answer that was lost is settled by asking, and no key is left over", async () => {
  const before = keys.count();
  const { id, path } = await make({
    kind: "fireworks-api-key",
    connection: keysConnection,
    settings: { user: "robot" },
  });
  bench.road.trouble = "lost";
  await run(id);
  expect(keys.count()).toBe(before + 1);
  expect(await get(id)).toMatchObject({ state: "failing" });
  expect(await read(path)).toEqual({});
  await set(id, { nextTryAt: null });
  await run(id);
  const { FIREWORKS_API_KEY: apiKey = "" } = await read(path);
  expect(keys.works({ apiKey })).toBe(true);
  expect(keys.count()).toBe(before + 1);
  expect(await get(id)).toMatchObject({ state: "ready", problem: null });
});

/** Everything that the engine says to a database or a service is a point at which the server may die. */
const dying = new AsyncLocalStorage<{ left: number; answered: boolean }>();
async function mortal<T>(work: () => Promise<T>): Promise<T> {
  const life = dying.getStore();
  if (!life) return work();
  life.left--;
  if (life.left > 0) return work();
  // Killed before it was sent, or after it was done and before we heard of it. Nothing leaves us after that.
  if (life.left === 0 && life.answered) await work().catch(() => undefined);
  throw new Error("The server is dead.");
}
/** Says whether it came to the end alive. */
const crash = async (work: () => Promise<unknown>, left: number, answered: boolean) => {
  const life = { left, answered };
  await dying.run(life, work).catch(() => undefined);
  if (life.left > 0) return false;
  // The connections of a server that is gone are closed by the database.
  await bench.server.database.admin(
    "select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and state like 'idle in transaction%'",
  );
  await Bun.sleep(10);
  return true;
};

/** Alone, or on a connection of its own. What the pool asks for itself passes with a callback. */
const speakers = [Pg.prototype, Pool.prototype].map((prototype: any) => ({ prototype, query: prototype.query }));
test.each([
  ["accounts that take turns", "postgres-credentials"],
  ["keys", "fireworks-api-key"],
] as const)(
  "a server that dies at any step: %s",
  async (_, kind) => {
    const isKeys = kind === "fireworks-api-key";
    const names = isKeys ? [] : await accounts();
    const { id, path } = await make(
      isKeys ? { kind, connection: keysConnection, settings: { user: "robot" } } : { settings: { accounts: names } },
    );
    await run(id);
    await over(id);
    await run(id);
    const before = keys.count();
    const good = async () => {
      if (!isKeys) return works(path);
      const { FIREWORKS_API_KEY: apiKey = "" } = await read(path);
      expect(keys.works({ apiKey })).toBe(true);
    };
    const send = bench.road.send;
    for (const { prototype, query } of speakers)
      prototype.query = function (...given: unknown[]) {
        const ask = () => query.apply(this, given);
        return typeof given.at(-1) === "function" || !dying.getStore() ? ask() : mortal(ask);
      };
    bench.server.services.send = (...given) => mortal(() => send(...given));
    let points = 0;
    try {
      for (const answered of [false, true])
        for (let left = 1; ; left++) {
          // A whole turn: the old one ends, a new one is made, checked and published.
          await set(id, { askedBy: "Test", busyUntil: null, nextTryAt: null });
          await over(id);
          const { count: rotated } = await get(id);
          const died = await crash(() => run(id), left, answered);
          // Whatever happened, the state can be read, and what is in the secrets works.
          await good();
          const row = await rowOf(id);
          const held = await openHeld(bench.server.services, bench.server.database.system, row);
          expect(held.current).toBeDefined();
          if (!died) break;
          points++;
          await set(id, { busyUntil: null });
          await run(id);
          await good();
          expect(await get(id)).toMatchObject({ problem: null, count: expect.any(Number) });
          expect((await get(id)).count).toBeGreaterThanOrEqual(rotated + (row.askedBy ? 1 : 0));
          expect((await rowOf(id)).step).toBeNull();
          if (isKeys) expect(keys.count()).toBeLessThanOrEqual(before + 1);
        }
    } finally {
      for (const { prototype, query } of speakers) prototype.query = query;
      bench.server.services.send = send;
    }
    expect(points).toBeGreaterThan(30);
    await over(id);
    await set(id, { askedBy: null, nextTryAt: null, busyUntil: null });
    await run(id);
    await good();
    if (isKeys) expect(keys.count()).toBe(before);
  },
  120_000,
);

test("one account has a gap, and that is said", async () => {
  const [only] = await accounts(1);
  const { id, path, gap } = await make({ settings: { accounts: [only] }, names: { username: "DB_USER" } });
  expect(gap).toBe(true);
  await run(id);
  const { DB_USER, POSTGRES_PASSWORD = "" } = await read(path);
  expect(DB_USER).toBe(only!);
  await login(only!, POSTGRES_PASSWORD);
  expect(await fails(login(only!, "typed-by-hand"))).toContain("authentication failed");
  expect(await get(id)).toMatchObject({ state: "ready", oldEndsAt: null });
});

test("what a rotation writes is not changed by hand, until the rotation is stopped", async () => {
  const { boss, project } = bench;
  const { id, path } = await make({ settings: { accounts: await accounts() } });
  await run(id);
  const write = (value: string) =>
    boss.call(secrets.write, {
      project,
      body: { environment: "dev", path, secrets: [{ name: "POSTGRES_PASSWORD", value }] },
    });
  expect((await refused(write("mine"))).code).toBe("protected");
  expect(
    (await refused(boss.call(contract.folders.delete, { project, body: { environment: "dev", path } }))).code,
  ).toBe("protected");
  const again = await refused(
    boss.call(routes.create, {
      project,
      body: {
        name: "Second",
        kind: "postgres-credentials",
        connection: bench.connection.id,
        environment: "dev",
        path,
        settings: { accounts: ["x"] },
      },
    }),
  );
  expect(again.code).toBe("conflict");
  // A folder that moves takes its rotation along.
  await boss.call(contract.folders.move, { project, body: { environment: "dev", path, to: `${path}-moved` } });
  expect((await get(id)).path).toBe(`${path}-moved`);
  await over(id);
  await set(id, { askedBy: "Test" });
  await run(id);
  await works(`${path}-moved`);

  expect((await refused(boss.call(contract.projects.deleteEnvironment, { project, environment: "dev" }))).code).toBe(
    "in_use",
  );
  const old = (await openHeld(bench.server.services, bench.server.database.system, await rowOf(id))).old as {
    account: string;
    password: string;
  };
  await boss.call(routes.delete, { project, rotation: id });
  await run(id);
  // It is out of sight, and still ends the old one on time.
  expect((await refused(get(id))).status).toBe(404);
  await login(old.account, old.password);
  await over(id);
  await run(id);
  expect(await fails(login(old.account, old.password))).toContain("authentication failed");
  expect(await rowOf(id)).toBeUndefined();
  await boss.call(secrets.write, {
    project,
    body: { environment: "dev", path: `${path}-moved`, secrets: [{ name: "POSTGRES_PASSWORD", value: "mine" }] },
  });
});

test("it comes on its day at the hour of the organisation, and not while it is paused", async () => {
  const { boss, project, server } = bench;
  await boss.call(contract.organizations.update, { body: { timeZone: "Africa/Tripoli" } });
  const { id } = await make({ settings: { accounts: await accounts() }, days: 7, at: "03:30" });
  await run(id);
  const { nextAt } = await get(id);
  const day = (date: Date) => date.toLocaleString("sv-SE", { timeZone: "Africa/Tripoli" });
  expect(day(new Date(nextAt!))).toBe(`${day(new Date(Date.now() + 7 * 86_400_000)).slice(0, 10)} 03:30:00`);
  const update = (body: object) => boss.call(routes.update, { project, rotation: id, body });
  const other = await update({ days: 1, at: "04:00" });
  expect(day(new Date(other.nextAt!))).toBe(`${day(new Date(Date.now() + 86_400_000)).slice(0, 10)} 04:00:00`);
  const due = async () => {
    await server.database.system.execute(sql`delete from jobs.job where name = 'rotations.run'`);
    await dueRotations(server.services);
    const { rows } = await server.database.system.execute(
      sql`select 1 from jobs.job where name = 'rotations.run' and data->>'id' = ${id}`,
    );
    return rows.length === 1;
  };
  await over(id);
  await run(id);
  expect(await due()).toBe(false);
  await set(id, { nextAt: new Date(Date.now() - 1000) });
  expect(await due()).toBe(true);
  expect((await update({ paused: true })).state).toBe("paused");
  expect(await due()).toBe(false);
  // It was missed in the meantime, and comes in the next night.
  expect(new Date((await update({ paused: false })).nextAt!).getTime()).toBeGreaterThan(Date.now());
  expect(await due()).toBe(false);
  await set(id, { nextAt: new Date(Date.now() - 1000) });
  await run(id);
  expect((await get(id)).count).toBe(2);
});

test("a rotation that fails tries again, tells people once, and changes nothing", async () => {
  const { boss, project } = bench;
  const both = await accounts();
  const { id, path } = await make({ settings: { accounts: both } });
  await run(id);
  const good = await works(path);
  await over(id);
  await set(id, { askedBy: "Test" });
  await ask(bench.shop.url, `alter role ${(await openedAccount(id))!} rename to away_${count}`);
  roles.push(`away_${count}`);
  for (let i = 0; i < 4; i++) {
    await set(id, { nextTryAt: null });
    await run(id);
  }
  const now = await get(id);
  expect(now).toMatchObject({ state: "failing", count: 1 });
  expect(now.problem).toBeTruthy();
  expect(await works(path)).toEqual(good);
  const { items } = await boss.call(events.list, { project, query: { kinds: "rotation.failed" } });
  expect(items.filter((event) => (event.data as { id: string }).id === id)).toHaveLength(1);
  const { items: told } = await boss.call(notices.list, {});
  expect(told.filter((notice) => notice.kind === "rotation-failed")).toHaveLength(1);
  const { nextTryAt } = await rowOf(id);
  expect(nextTryAt!.getTime() - Date.now()).toBeGreaterThan(5 * 60_000);
  await ask(bench.shop.url, `alter role away_${count} rename to ${(await openedAccount(id))!}`);
  await boss.call(routes.rotate, { project, rotation: id, body: { cut: true } });
  await run(id);
  expect(await get(id)).toMatchObject({ state: "ready", problem: null, count: 2 });
  await works(path);

  // Another time is another story, so it is told again.
  for (const name of both) await ask(bench.shop.url, `alter role ${name} rename to ${name}_gone`);
  roles.push(...both.map((name) => `${name}_gone`));
  await set(id, { askedBy: "Test" });
  for (let i = 0; i < 3; i++) {
    await set(id, { nextTryAt: null });
    await run(id);
  }
  const { items: again } = await boss.call(notices.list, {});
  expect(again.filter((notice) => notice.kind === "rotation-failed")).toHaveLength(2);
});
/** The account whose turn comes next, or that has to end now. */
const openedAccount = async (id: string) => {
  const { old } = await openHeld(bench.server.services, bench.server.database.system, await rowOf(id));
  return old && "account" in old ? old.account : undefined;
};

test("on a protected path it begins when somebody has approved it, and goes when nobody did", async () => {
  const { boss, project, server } = bench;
  const reviewer = await join(server, boss, "Reviewer");
  const principal = { kind: "user" as const, id: reviewer.person.id };
  await boss.call(contract.projects.grant, { project, body: { principal, role: "viewer" } });
  await boss.call(contract.policies.create, {
    project,
    body: {
      kind: "change",
      name: "Guard",
      environments: ["prod"],
      steps: [{ approvers: [principal], needed: 1 }],
    },
  });
  const place = { environment: "prod", path: "/" };
  const names = await accounts();
  const list = async () =>
    (await boss.call(secrets.list, { project, query: { ...place, reveal: "true" } })).items.map((one) => one.name);
  const review = (request: string, decision: "approve" | "refuse") =>
    reviewer.call(contract.requests.review, { project, request, body: { decision } });

  const no = await make({ ...place, name: "Refused", settings: { accounts: names } });
  expect(no).toMatchObject({ state: "asked", request: expect.any(String) });
  const shown = await reviewer.call(contract.requests.get, { project, request: no.request! });
  expect(shown.changes.map(({ name, kind }) => [name, kind])).toEqual([
    ["POSTGRES_USER", "create"],
    ["POSTGRES_PASSWORD", "create"],
  ]);
  // Whoever approves sees where the values come from, and it cannot become another place behind their back.
  expect(shown.reason).toContain(bench.connection.name);
  expect(
    (await refused(boss.call(routes.update, { project, rotation: no.id, body: { connection: bench.connection.id } })))
      .code,
  ).toBe("approval_needed");
  // Neither the clock nor a person can begin it early.
  await set(no.id, { nextAt: new Date(0) });
  await run(no.id);
  expect((await refused(boss.call(routes.rotate, { project, rotation: no.id, body: {} }))).code).toBe(
    "approval_needed",
  );
  expect(await list()).toEqual([]);
  await login(names[0]!, "typed-by-hand");
  await review(no.request!, "refuse");
  expect((await refused(get(no.id))).status).toBe(404);

  const yes = await make({ ...place, name: "Approved", settings: { accounts: names } });
  expect((await review(yes.request!, "approve")).status).toBe("merged");
  await run(yes.id);
  expect(await get(yes.id)).toMatchObject({ state: "overlap", request: null, count: 1 });
  expect(await list()).toEqual(["POSTGRES_PASSWORD", "POSTGRES_USER"]);
  expect(
    (await refused(boss.call(routes.update, { project, rotation: yes.id, body: { connection: bench.connection.id } })))
      .code,
  ).toBe("approval_needed");

  const old = await make({
    ...place,
    name: "Forgotten",
    settings: { accounts: names },
    names: { username: "U", password: "P" },
  });
  await server.database.system.execute(
    sql`update requests set expires_at = now() - interval '1 second' where id = ${old.request}`,
  );
  await cleanUp(server.services);
  expect((await refused(get(old.id))).status).toBe(404);
});

test("only whoever may, and only with a connection that fits", async () => {
  const { boss, project, server } = bench;
  const dev = await join(server, boss, "Reader");
  await boss.call(contract.projects.grant, {
    project,
    body: { principal: { kind: "user", id: dev.person.id }, role: "viewer" },
  });
  const { items } = await dev.call(routes.list, { project });
  expect(JSON.stringify(items)).not.toContain("sealed");
  const [first] = (await boss.call(routes.list, { project })).items;
  expect((await refused(dev.call(routes.rotate, { project, rotation: first!.id, body: {} }))).status).toBe(403);
  // Whoever sets one up writes its secrets, and so has to be somebody who may.
  const planner = await join(server, boss, "Planner");
  await boss.call(contract.projects.grant, {
    project,
    body: {
      principal: { kind: "user", id: planner.person.id },
      rules: [
        { effect: "allow", actions: ["project.read", "secrets.*", "rotations.manage"] },
        { effect: "deny", actions: ["secrets.write"], names: ["LIVE_*"] },
      ] as never,
    },
  });
  const plan = (username: string) =>
    planner.call(routes.create, {
      project,
      body: {
        ...{ name: username, kind: "postgres-credentials", connection: bench.connection.id, environment: "dev" },
        ...{ settings: { accounts: ["a"] }, names: { username, password: "PLAN_PASSWORD" } },
      },
    });
  expect((await refused(plan("LIVE_USER"))).status).toBe(403);
  expect((await plan("PLAN_USER")).state).toBe("new");
  expect((await refused(make({ connection: keysConnection, settings: { accounts: ["a"] } }))).code).toBe(
    "invalid_request",
  );
  expect((await refused(make({ settings: { accounts: ["a"] }, names: { nothing: "X" } }))).code).toBe(
    "invalid_request",
  );
  expect((await refused(make({ settings: { accounts: ["a"] }, names: { username: "X", password: "X" } }))).code).toBe(
    "invalid_request",
  );
  expect((await refused(make({ settings: {} }))).code).toBe("invalid_request");
  await cleanUp(server.services);
});
