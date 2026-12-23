import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { leases } from "@hirz/db";
import { and, eq, sql } from "drizzle-orm";
import { cleanUp } from "../../apps/api/src/modules/cleanup";
import { endLease, sweepLeases } from "../../apps/api/src/modules/dynamic/engine";
import { ask, customerBench, fails } from "../support/customer";
import { Client, join, refused } from "../support/server";

const { dynamic, machines, notices, events } = contract;
let bench: Awaited<ReturnType<typeof customerBench>>;
let orders: string;
beforeAll(async () => {
  bench = await customerBench();
  orders = (await make("orders-reader")).id;
});
afterAll(() => bench?.stop());

const make = (name: string, body: object = {}) =>
  bench.boss.call(dynamic.create, {
    project: bench.project,
    body: {
      name,
      kind: "postgresql",
      connection: bench.connection.id,
      environment: "dev",
      settings: { schema: "public", rights: "read" },
      ...body,
    },
  });
const lease = async (client: Client = bench.boss, seconds?: number, name = orders) => {
  const made = await client.call(dynamic.lease, { project: bench.project, dynamic: name, body: { seconds } });
  const url = made.fields.url!.value;
  return { ...made, url, reads: () => ask(url, "select * from orders") };
};
const system = () => bench.server.database.system;
/** What the workers do, until nothing is left to do. */
const work = async () => {
  const { services } = bench.server;
  await sweepLeases(services);
  for (const { id } of await system().select({ id: leases.id }).from(leases)) await endLease(services, { id });
};
const later = (id: string, what: Partial<typeof leases.$inferInsert>) =>
  system().update(leases).set(what).where(eq(leases.id, id));
const stateOf = async (id: string) =>
  (await bench.boss.call(dynamic.leases, { project: bench.project, query: { all: "true" } })).items.find(
    (row) => row.id === id,
  );
const queued = async (name: string) => {
  const { rows } = await system().execute(
    sql`select data, start_after as at from jobs.job where name = ${name} and state = 'created' order by created_on desc`,
  );
  return rows as { data: { id: string }; at: string }[];
};

test("setting one up tries it out and leaves nothing behind", async () => {
  const { boss, project, shop } = bench;
  expect(
    await ask(
      shop.url,
      "select rolname from pg_roles where rolname like 'hirz\\_%' and rolvaliduntil < now() + interval '6 minutes'",
    ),
  ).toEqual([]);
  expect(await system().$count(leases)).toBe(0);
  const wrong = await refused(make("broken", { settings: { schema: "not_there", rights: "read" } }));
  expect(wrong).toMatchObject({ code: "provider_failed" });
  expect(wrong.message).toContain("not_there");
  await work();
  expect((await boss.call(dynamic.list, { project })).items.map((item) => item.name)).toEqual(["orders-reader"]);
  expect((await refused(make("orders-reader"))).code).toBe("already_exists");
  expect((await refused(make("long", { usual: 7200, longest: 3600 }))).code).toBe("invalid_request");
  expect((await refused(make("nowhere", { connection: null }))).code).toBe("invalid_request");
  expect((await refused(make("lost", { path: "/missing" }))).code).toBe("not_found");
});

test("a lease works for what it was made for, and nothing of it is kept", async () => {
  const made = await lease();
  expect(await made.reads()).toEqual([{ id: 1 }]);
  expect(await fails(ask(made.url, "insert into orders values (2)"))).toContain("permission denied");
  expect(made).toMatchObject({ state: "active", renews: true, environment: "dev", holder: { name: "Boss" } });
  expect(made.fields.password!.secret).toBe(true);
  expect(made.fields.host!.secret).toBe(false);
  const password = made.fields.password!.value;
  const { rows } = await system().execute(sql`select l::text as all from leases l`);
  expect(JSON.stringify(rows)).not.toContain(password);
  const answer = await bench.boss.call(dynamic.leases, { project: bench.project });
  expect(JSON.stringify(answer)).not.toContain(password);
  // Two leases are two users.
  const other = await lease();
  expect(other.name).not.toBe(made.name);
  await bench.boss.call(dynamic.end, { project: bench.project, lease: other.id, body: {} });
  expect(await fails(other.reads())).toMatch(/authentication failed|does not exist/);
  expect(await made.reads()).toHaveLength(1);
});

test("it ends on time, at the database too, and the time can be moved up to the longest", async () => {
  const { boss, project, shop } = bench;
  const made = await lease(boss, 60);
  const job = (await queued("leases.end")).find(({ data }) => data.id === made.id)!;
  expect(Math.abs(new Date(job.at).getTime() - new Date(made.expiresAt).getTime())).toBeLessThan(2000);
  const until = async () =>
    (
      (await ask(shop.url, `select rolvaliduntil as at from pg_roles where rolname = '${made.name}'`))[0]!.at as Date
    ).getTime();
  const first = await until();
  const renewed = await boss.call(dynamic.renew, { project, lease: made.id, body: { seconds: 7200 } });
  expect(new Date(renewed.expiresAt).getTime()).toBeGreaterThan(new Date(made.expiresAt).getTime());
  expect(await until()).toBeGreaterThan(first + 3_600_000);
  // The job of the first end comes too early now, and does nothing.
  await endLease(bench.server.services, { id: made.id });
  expect(await made.reads()).toHaveLength(1);
  const most = await boss.call(dynamic.renew, { project, lease: made.id, body: { seconds: 30 * 86_400 } });
  expect(most.expiresAt).toBe(made.latest);
  expect(most.renews).toBe(false);
  expect((await refused(lease(boss, 90_000))).code).toBe("invalid_request");
  await later(made.id, { expiresAt: new Date() });
  await work();
  expect(await fails(made.reads())).not.toBe("");
  expect(await shop.is(made.name)).toBe(false);
  expect(await stateOf(made.id)).toMatchObject({ state: "ended", problem: null });
  expect((await refused(boss.call(dynamic.renew, { project, lease: made.id, body: {} }))).code).toBe("conflict");
  const { items } = await boss.call(contract.audit.list, { query: { limit: "50" } });
  expect(items.find((event) => event.action === "dynamic.ended")).toMatchObject({
    actor: { name: "Lease: orders-reader" },
    target: "orders-reader",
    details: { credential: made.name, holder: "Boss" },
  });
});

/** Lets everything through, and keeps back every answer after the user was made. */
async function deafRoad() {
  const { host, port } = bench.shop;
  const made = Promise.withResolvers<void>();
  const server = Bun.listen<{ other?: import("bun").Socket; early: Buffer[]; deaf?: boolean }>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      async open(socket) {
        socket.data = { early: [] };
        const other = await Bun.connect({
          hostname: host,
          port,
          socket: {
            data(_, chunk) {
              if (!socket.data.deaf) socket.write(chunk);
              else if (chunk.includes("CREATE ROLE")) made.resolve();
            },
            close: () => void socket.end(),
          },
        });
        socket.data.other = other;
        for (const chunk of socket.data.early.splice(0)) other.write(chunk);
      },
      data(socket, chunk) {
        if (/create (role|user)/i.test(chunk.toString("latin1"))) socket.data.deaf = true;
        if (socket.data.other) socket.data.other.write(chunk);
        else socket.data.early.push(Buffer.from(chunk));
      },
      close: (socket) => void socket.data.other?.end(),
    },
  });
  return { port: server.port, made: made.promise, stop: () => server.stop(true) };
}

test("a server that is killed in the middle leaves a credential that is found and taken away", async () => {
  const { server, boss, project, shop } = bench;
  const road = await deafRoad();
  await boss.call(contract.connections.update, {
    connection: bench.connection.id,
    body: { settings: { ...shop.settings, port: shop.port } },
  });
  const slow = await boss.call(contract.connections.create, {
    body: { kind: "postgresql", name: "Slow road", settings: { ...shop.settings, port: road.port } },
  });
  // Set up over the good way, then moved, because trying it out would hang as well.
  const { id } = await make("slow");
  await system().execute(sql`update dynamic_secrets set connection_id = ${slow.id} where id = ${id}`);

  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const { config, rootKey } = server;
  const child = Bun.spawn(["bun", `${import.meta.dir}/../../apps/api/src/server.ts`], {
    env: {
      PATH: process.env.PATH!,
      DATABASE_URL: server.database.url,
      HIRZ_ROOT_KEY: rootKey,
      HIRZ_SESSION_SECRET: config.HIRZ_SESSION_SECRET,
      HIRZ_URL: config.HIRZ_URL,
      HIRZ_ALLOW_PRIVATE_TARGETS: "true",
      HIRZ_TRUSTED_PROXIES: "1",
      HIRZ_PORT: String(port),
    },
    stdout: "ignore",
    stderr: "inherit",
  });
  const other = new Client(`http://127.0.0.1:${port}`, config.HIRZ_URL);
  other.cookies = boss.cookies;
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(`${other.url}/health`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await Bun.sleep(100);
  }
  const asked = other.call(dynamic.lease, { project, dynamic: "slow", body: {} }).catch((error) => error);
  // An answer at this point can only be a refusal.
  await Promise.race([road.made, asked.then((error) => Promise.reject(error))]);
  child.kill(9);
  await child.exited;
  expect(await asked).toBeInstanceOf(Error);
  road.stop();

  const [row] = await system()
    .select()
    .from(leases)
    .where(and(eq(leases.state, "issuing"), eq(leases.dynamicName, "slow")));
  expect(row).toMatchObject({ dynamicName: "slow" });
  // It is there, whatever nobody heard about it.
  for (let i = 0; i < 50 && !(await shop.is(row!.name)); i++) await Bun.sleep(50);
  expect(await shop.is(row!.name)).toBe(true);
  // Somebody may still be at it, so the sweep waits.
  await work();
  expect(await shop.is(row!.name)).toBe(true);
  // The way is good again, and the time of whoever began is over.
  await later(row!.id, { busyUntil: new Date(Date.now() - 1000), connectionId: bench.connection.id });
  await work();
  expect(await shop.is(row!.name)).toBe(false);
  expect(await stateOf(row!.id)).toMatchObject({ state: "ended" });
}, 60_000);

test("whoever loses access loses the credentials", async () => {
  const { server, boss, project, shop } = bench;
  const gone = async (what: string, name: string, cut: () => Promise<unknown>) => {
    await system().execute(sql`delete from jobs.job where name = 'leases.sweep'`);
    expect(await shop.is(name), what).toBe(true);
    await cut();
    expect(await queued("leases.sweep"), what).toHaveLength(1);
    await work();
    expect(await shop.is(name), what).toBe(false);
  };
  const stays = await lease();

  const { token, id: tokenId } = await boss.call(contract.tokens.create, { body: { name: "Laptop", days: 1 } });
  const laptop = Object.assign(new Client(server.url), { token });
  await gone("a token", (await lease(laptop)).name, () => boss.call(contract.tokens.revoke, { token: tokenId }));

  const machine = async (name: string) => {
    const { id } = await boss.call(machines.create, { body: { name, role: "member" } });
    await boss.call(contract.projects.grant, {
      project,
      body: { principal: { kind: "machine", id }, role: "developer" },
    });
    await boss.call(machines.setMethod, { machine: id, kind: "universal", body: {} });
    const { clientId, clientSecret } = await boss.call(machines.createClientSecret, { machine: id, body: {} });
    const { token } = await server
      .client()
      .call(machines.signIn, { body: { method: "universal", clientId, clientSecret } });
    return { id, client: Object.assign(new Client(server.url), { token }) };
  };
  const [ci, bot] = [await machine("CI"), await machine("Bot")];
  await gone("a machine that is turned off", (await lease(ci.client)).name, () =>
    boss.call(machines.update, { machine: ci.id, body: { disabled: true } }),
  );
  await gone("a machine that is deleted", (await lease(bot.client)).name, () =>
    boss.call(machines.delete, { machine: bot.id }),
  );

  const person = await join(server, boss, "Dev", "admin");
  const invite = () =>
    boss.call(contract.projects.grant, {
      project,
      body: { principal: { kind: "user", id: person.person.id }, role: "developer" },
    });
  await invite();
  const { items } = await boss.call(contract.organizations.members, {});
  const member = items.find((item) => item.email === person.person.email)!;
  const theirs = await lease(person);
  await gone("a member who is suspended", theirs.name, () =>
    boss.call(contract.organizations.updateMember, { member: member.id, body: { suspended: true } }),
  );
  await boss.call(contract.organizations.updateMember, { member: member.id, body: { suspended: false } });
  await gone("a member who left", (await lease(person)).name, () =>
    boss.call(contract.organizations.removeMember, { member: member.id }),
  );

  const extra = await make("extra");
  await gone("a dynamic secret that is deleted", (await lease(boss, undefined, "extra")).name, () =>
    boss.call(dynamic.delete, { project, dynamic: extra.id }),
  );
  expect(await stays.reads()).toHaveLength(1);
  const [row] = await system().select().from(leases).where(eq(leases.id, stays.id));
  expect(row).toMatchObject({ state: "active", failures: 0 });
});

test("a revoked token takes down what the tokens below it made", async () => {
  const { server, boss, shop } = bench;
  const { token, id } = await boss.call(contract.tokens.create, { body: { name: "Parent", days: 1 } });
  const made = await lease(Object.assign(new Client(server.url), { token }));
  const [parent] = (await system().execute(sql`select * from tokens where id = ${id}`)).rows as any[];
  const { rows } =
    await system().execute(sql`insert into tokens (id, org_id, kind, principal_kind, principal_id, name, hash, hint, parent_id, expires_at)
    values (${Bun.randomUUIDv7()}, ${parent.org_id}, 'agent', 'user', ${parent.principal_id}, 'Child', ${crypto.randomUUID()}, 'x', ${id}, now() + interval '1 day') returning id`);
  await later(made.id, { tokenId: (rows[0] as { id: string }).id });
  await work();
  expect(await shop.is(made.name)).toBe(true);
  await boss.call(contract.tokens.revoke, { token: id });
  await work();
  expect(await shop.is(made.name)).toBe(false);
});

test("people only end and renew their own leases, and see only what they may", async () => {
  const { server, boss, project } = bench;
  const [reader, dev] = [await join(server, boss, "Reader"), await join(server, boss, "Coder")];
  const give = (id: string, role: string) =>
    boss.call(contract.projects.grant, { project, body: { principal: { kind: "user", id }, role } });
  await give(dev.person.id, "developer");
  await give(reader.person.id, "viewer");
  const [mine, bosses] = [await lease(dev), await lease()];
  expect((await refused(lease(reader))).status).toBe(403);
  expect((await refused(dev.call(dynamic.end, { project, lease: bosses.id, body: {} }))).status).toBe(403);
  expect((await refused(dev.call(dynamic.renew, { project, lease: bosses.id, body: {} }))).status).toBe(403);
  expect((await dev.call(dynamic.end, { project, lease: mine.id, body: {} })).state).toBe("ended");
  const stranger = await join(server, boss, "Stranger");
  expect((await refused(stranger.call(dynamic.list, { project }))).status).toBe(404);
  // Whoever manages it ends any of them.
  const again = await lease(dev);
  expect((await boss.call(dynamic.end, { project, lease: again.id, body: {} })).state).toBe("ended");
});

test("one that cannot be ended is tried again, told to people once, and can be let go", async () => {
  const { boss, project, shop, connection } = bench;
  const made = await lease();
  await ask(shop.url, `create table owned (id int)`, `alter table owned owner to ${made.name}`);
  const settings = (port: number) =>
    boss
      .call(contract.connections.update, { connection: connection.id, body: { settings: { ...shop.settings, port } } })
      .catch(() => undefined);
  // The other side is away.
  await system().execute(
    sql`update connections set settings = jsonb_set(settings, '{port}', '1') where id = ${connection.id}`,
  );
  await later(made.id, { expiresAt: new Date() });
  for (let i = 0; i < 4; i++) {
    await later(made.id, { nextTryAt: new Date(0) });
    await work();
  }
  const row = await stateOf(made.id);
  expect(row).toMatchObject({ state: "ending" });
  expect(row!.problem).toBeTruthy();
  const told = async () =>
    (await boss.call(events.list, { project, query: { kinds: "lease.stuck" } })).items.map((event) => event.data);
  expect(await told()).toHaveLength(1);
  expect(await told()).toMatchObject([{ dynamic: "orders-reader", name: made.name }]);
  expect((await boss.call(notices.list, {})).items.filter((notice) => notice.kind === "lease-stuck")).toHaveLength(1);
  expect((await boss.call(dynamic.end, { project, lease: made.id, body: {} })).state).toBe("ending");
  await settings(shop.port);
  await later(made.id, { nextTryAt: new Date(0) });
  await work();
  expect(await stateOf(made.id)).toMatchObject({ state: "ended", problem: null });
  expect(await shop.is(made.name)).toBe(false);

  const lost = await lease();
  await system().execute(
    sql`update connections set settings = jsonb_set(settings, '{port}', '1') where id = ${connection.id}`,
  );
  const let_ = await boss.call(dynamic.end, { project, lease: lost.id, body: { forget: true } });
  expect(let_).toMatchObject({ state: "ended" });
  expect(let_.problem).toBeTruthy();
  await settings(shop.port);
  await ask(shop.url, `drop owned by ${lost.name}`, `drop role ${lost.name}`);
});

test("a deleted project ends its leases, and a connection in use stays", async () => {
  const { boss, project, connection, shop } = bench;
  const made = await lease();
  expect((await refused(boss.call(contract.connections.delete, { connection: connection.id }))).code).toBe("in_use");
  await boss.call(contract.projects.delete, { project });
  await work();
  expect(await shop.is(made.name)).toBe(false);
  await boss.call(contract.projects.restore, { project });
  // The names of ended ones stay for a season.
  await later(made.id, { endedAt: new Date(Date.now() - 91 * 86_400_000) });
  await cleanUp(bench.server.services);
  expect(await stateOf(made.id)).toBeUndefined();
});
