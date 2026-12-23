import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join as pathTo } from "node:path";
import { fromServer } from "@hirz/broker";
import { contract } from "@hirz/contracts";
import { leases, agentSessions as rows, tokens } from "@hirz/db";
import { $ } from "bun";
import { eq, sql } from "drizzle-orm";
import { cleanUp } from "../../apps/api/src/modules/cleanup";
import { type AgentBench, agentBench } from "../support/agents";
import { commandLine, until } from "../support/cli";
import { customer, fails } from "../support/customer";
import { Client, join, refused } from "../support/server";

const { agentSessions, bundles, broker, agentServices, connections, dynamic, machines, projects } = contract;
let bench: AgentBench;
beforeAll(async () => {
  bench = await agentBench();
  const { id } = await bench.service("shop-api");
  await bench.bundle("helper", [id]);
}, 60_000);
afterAll(() => bench?.stop());
const running = async () => (await bench.boss.call(agentSessions.list, { query: {} })).items;

test("a session opens the proxy and nothing else, and is kept only as a hash", async () => {
  const { boss, start, curl, url, key, server } = bench;
  const made = await start("helper", { name: "Fixer", task: "Answer tickets" });
  expect(made).toMatchObject({ state: "running", mine: true, services: ["shop-api"], task: "Answer tickets" });
  const answer = await curl(made.token, `${url}/v1/orders`);
  expect(answer.status).toBe(200);
  expect(bench.api.seen.at(-1)!.headers.authorization).toBe(`Bearer ${key}`);
  expect(answer.body).not.toContain(key);

  const agent = new Client(server.url);
  for (const token of [made.token, made.key]) {
    agent.token = token;
    expect((await refused(agent.call(projects.list))).code).toBe("not_signed_in");
  }
  const { rows } = await server.database.system.execute(
    sql`select t::text as all from tokens t union all select s::text from agent_sessions s`,
  );
  expect(JSON.stringify(rows)).not.toContain(made.token);
  const [log] = (
    await until(async () => {
      const { items } = await boss.call(agentSessions.requests, { session: made.id, query: {} });
      return items.length ? items : undefined;
    })
  ).slice(-1);
  expect(log).toMatchObject({
    service: "shop-api",
    method: "GET",
    target: `${bench.api.host}/v1/orders`,
    outcome: "allowed",
    status: 200,
  });
});

test("stopping a session cuts open connections within two seconds", async () => {
  const { boss, start, curl, url, api } = bench;
  const made = await start("helper", { name: "Slow" });
  // The other side begins to answer and never ends.
  const listeners = api.server.listeners("request");
  api.server.removeAllListeners("request");
  let open = 0;
  api.server.on("request", (_, answer) => {
    answer.write("first piece\n");
    open++;
  });
  const held = curl(made.token, `${url}/v1/stream`, "-N");
  await until(() => open === 1);
  await Bun.sleep(300);
  const began = Date.now();
  await boss.call(agentSessions.stop, { session: made.id });
  const answer = await held;
  expect(Date.now() - began).toBeLessThan(2000);
  expect(answer.body).toContain("first piece");
  expect(answer.code).not.toBe(0);
  api.server.removeAllListeners("request");
  for (const listener of listeners) api.server.on("request", listener as never);

  expect((await curl(made.token, `${url}/v1/orders`)).error).toContain("407");
  expect(await boss.call(agentSessions.get, { session: made.id })).toMatchObject({ state: "stopped", endedBy: "Boss" });
});

test("a child never has more than its parent, and ends with it", async () => {
  const { boss, start, service, bundle, server, curl, url } = bench;
  const [one, two] = [await service("one"), await service("two")];
  await bundle("both", [one.id, two.id]);
  const parent = await start("both", { services: ["one"], seconds: 600 });
  const agent = new Client(server.url);
  const child = (body: object) => agent.call(broker.child, { body: { token: parent.token, name: "Child", ...body } });
  expect((await refused(child({ services: ["two"] }))).code).toBe("not_found");
  const made = await child({ seconds: 86_400 });
  expect(made).toMatchObject({ services: ["one"], parent: parent.id });
  expect(Date.parse(made.expiresAt)).toBeLessThanOrEqual(Date.parse(parent.expiresAt));
  const grandchild = await agent.call(broker.child, { body: { token: made.token, services: [] } });
  expect(grandchild.services).toEqual([]);
  expect((await curl(grandchild.token, `${url}/v1/orders`)).status).toBe(403);
  expect((await curl(made.token, `${url}/v1/orders`)).status).toBe(200);

  await boss.call(agentSessions.stop, { session: parent.id });
  const states = await Promise.all([made, grandchild].map(({ id }) => boss.call(agentSessions.get, { session: id })));
  expect(states.map(({ state }) => state)).toEqual(["stopped", "stopped"]);
  expect((await refused(child({}))).code).toBe("not_signed_in");
  expect((await refused(agent.call(broker.child, { body: { token: made.token } }))).code).toBe("not_signed_in");
});

test("an agent that is done says so, and its end comes by itself too", async () => {
  const { boss, start, server } = bench;
  const [done, short] = [await start("helper"), await start("helper")];
  const agent = new Client(server.url);
  await agent.call(broker.leave, { body: { token: done.token } });
  expect((await boss.call(agentSessions.get, { session: done.id })).state).toBe("stopped");
  await server.database.system
    .update(tokens)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(tokens.id, short.id));
  expect(await boss.call(agentSessions.get, { session: short.id })).toMatchObject({ state: "expired" });
  expect((await refused(agent.call(broker.setUp, { body: { token: short.token } }))).code).toBe("not_signed_in");
  expect((await refused(start("helper", { seconds: 86_400 }))).code).toBe("invalid_request");
});

test("one switch stops every agent, and only those that somebody may stop", async () => {
  const { boss, start, bundle, server, project } = bench;
  const { items } = await boss.call(agentServices.list, { project });
  const mia = await join(server, boss, "Mia");
  expect((await refused(start("helper", {}, mia))).code).toBe("not_found");
  await bundle("shared", [items[0]!.id], {
    members: [
      { kind: "user", id: mia.person.id },
      { kind: "user", id: boss.person.id },
    ],
  });
  expect((await mia.call(bundles.mine)).items.map(({ name }) => name)).toEqual(["shared"]);
  const [hers, ours] = [await start("shared", { name: "Hers" }, mia), await start("shared", { name: "Ours" })];
  expect((await mia.call(agentSessions.list, { query: {} })).items.map(({ id }) => id)).toEqual([hers.id]);
  expect((await refused(mia.call(agentSessions.stop, { session: ours.id }))).code).toBe("not_found");
  expect(await mia.call(agentSessions.stopAll, { body: {} })).toEqual({ stopped: 1 });
  const again = await start("shared", {}, mia);
  expect((await running()).some(({ id }) => id === again.id)).toBe(true);
  const { stopped } = await boss.call(agentSessions.stopAll, { body: {} });
  expect(stopped).toBeGreaterThanOrEqual(2);
  expect(await running()).toEqual([]);
});

test("whoever leaves the bundle or the organisation takes their agents along", async () => {
  const { boss, start, server, project, curl, url } = bench;
  const [ben, eve] = [await join(server, boss, "Ben"), await join(server, boss, "Eve")];
  const member = (client: { person: { id: string } }) => ({ kind: "user" as const, id: client.person.id });
  await boss.call(bundles.update, {
    project,
    bundle: "shared",
    body: { members: [member(ben), member(eve), member(boss)] },
  });
  const [his, hers] = [await start("shared", {}, ben), await start("shared", {}, eve)];
  for (const { token } of [his, hers]) expect((await curl(token, `${url}/v1/orders`)).status).toBe(200);
  await boss.call(bundles.update, { project, bundle: "shared", body: { members: [member(eve), member(boss)] } });
  await until(async () => (await curl(his.token, `${url}/v1/orders`)).error.includes("407"), 4);
  const { items } = await boss.call(contract.organizations.members, { query: { search: "eve" } });
  await boss.call(contract.organizations.removeMember, { member: items[0]!.id });
  await until(async () => (await curl(hers.token, `${url}/v1/orders`)).error.includes("407"), 4);
});

test("a machine starts agents too, and its short token does not end them", async () => {
  const { boss, start, server, project, curl, url } = bench;
  const machine = await boss.call(machines.create, { body: { name: "Runner", role: "member" } });
  await boss.call(machines.setMethod, { machine: machine.id, kind: "token", body: {} });
  const { token } = await boss.call(machines.createToken, { machine: machine.id, body: { name: "ci", days: 1 } });
  const runner = new Client(server.url);
  runner.token = token;
  await boss.call(bundles.update, {
    project,
    bundle: "shared",
    body: {
      members: [
        { kind: "machine", id: machine.id },
        { kind: "user", id: boss.person.id },
      ],
    },
  });
  const made = await start("shared", { name: "Nightly" }, runner);
  expect(made.holder).toMatchObject({ kind: "machine", name: "Runner" });
  expect((await curl(made.token, `${url}/v1/orders`)).status).toBe(200);
  await boss.call(machines.update, { machine: machine.id, body: { disabled: true } });
  await until(async () => (await curl(made.token, `${url}/v1/orders`)).error.includes("407"), 4);
});

test("a proxy that serves one session gets only that one", async () => {
  const { start, makeProxy, server } = bench;
  const [mine, other] = [await start("helper"), await start("helper")];
  const agent = new Client(server.url);
  const open = (proof: string, token: string) => agent.call(broker.open, { body: { proof, token } });
  expect((await open(mine.key, mine.token)).id).toBe(mine.id);
  expect((await refused(open(mine.key, other.token))).code).toBe("not_signed_in");
  expect((await refused(open(mine.token, mine.token))).code).toBe("not_signed_in");
  expect(
    (await agent.call(broker.check, { body: { proof: mine.key, sessions: [mine.id, other.id] } })).sessions,
  ).toHaveLength(1);
  const child = await agent.call(broker.child, { body: { token: mine.token } });
  expect((await open(mine.key, child.token)).id).toBe(child.id);
  const proxy = makeProxy(mine.key);
  await proxy.ready;
  await proxy.stop();
});

test("without the server agents go on for a moment, and then nothing does", async () => {
  const { start, server, api, boss, certificate } = bench;
  const { token: proof } = await boss.call(contract.proxies.create, { body: { name: "Far away" } });
  const real = fromServer({ url: server.url, proof, version: "test" });
  let gone = false;
  const source = new Proxy(real, {
    get: (all, name: keyof typeof real) =>
      name === "isOver"
        ? all.isOver
        : (...args: never[]) => (gone ? Promise.reject(new Error("no way there")) : (all[name] as Function)(...args)),
  });
  const proxy = bench.makeProxy(proof, { source, patience: 3 });
  const port = await proxy.ready;
  const { token } = await start("helper");
  const ask = async () => {
    const to = `http://agent:${token}@127.0.0.1:${port}`;
    const run = $`curl -s -o /dev/null -w "%{http_code}" -x ${to} --cacert ${certificate} https://${api.host}/v1/orders`;
    return (await run.quiet().nothrow()).stdout.toString();
  };
  expect(await ask()).toBe("200");
  gone = true;
  await Bun.sleep(1200);
  expect(await ask()).toBe("200");
  await Bun.sleep(3500);
  expect(await ask()).toBe("000");
  // When the server is back, so is the agent.
  gone = false;
  expect(await ask()).toBe("200");
  await proxy.stop();
}, 20_000);

test("each session has a database credential of its own, which ends with it", async () => {
  const { boss, project, service, bundle, start, door, server, write } = bench;
  const shop = await customer();
  try {
    const connection = await boss.call(connections.create, {
      body: { kind: "postgresql", name: "Shop database", settings: shop.settings },
    });
    await boss.call(dynamic.create, {
      project,
      body: {
        name: "orders-reader",
        kind: "postgresql",
        connection: connection.id,
        environment: "dev",
        settings: { schema: "public", rights: "read" },
      },
    });
    await write({ DB_USER: "nobody" });
    const { id } = await service("orders", {
      kind: "postgresql",
      settings: {
        ...{ host: shop.host, port: shop.port, database: shop.database, tls: "off" },
        username: { dynamic: "orders-reader", part: "username" },
        password: { dynamic: "orders-reader", part: "password" },
      },
    });
    await bundle("data", [id]);
    const [a, b] = [await start("data"), await start("data")];
    const { ask } = await import("../support/customer");
    const [toA, toB] = [await door(a.token, "orders"), await door(b.token, "orders")];
    const at = (port: number) => `postgresql://agent@127.0.0.1:${port}/x`;
    const whoami = "select current_user::text as me, (select count(*)::int from orders) as orders";
    const [[first], [second], [again]] = [
      await ask(at(toA.port), whoami),
      await ask(at(toB.port), whoami),
      await ask(at(toA.port), whoami),
    ];
    expect(first).toMatchObject({ orders: 1 });
    expect(first!.me).toBe(again!.me);
    expect(first!.me).not.toBe(second!.me);
    expect(await fails(ask(at(toA.port), "insert into orders values (3)"))).toContain("permission denied");

    await boss.call(agentSessions.stop, { session: a.id });
    const { sweepLeases, endLease } = await import("../../apps/api/src/modules/dynamic/engine");
    await sweepLeases(server.services);
    for (const { id } of await server.database.system.select().from(leases)) await endLease(server.services, { id });
    expect(await shop.is(String(first!.me))).toBe(false);
    expect(await shop.is(String(second!.me))).toBe(true);
    for (const one of [toA, toB]) one.close();
    await boss.call(agentSessions.stop, { session: b.id });
    await sweepLeases(server.services);
    for (const { id } of await server.database.system.select().from(leases)) await endLease(server.services, { id });
  } finally {
    await shop.drop();
  }
});

test("what is over goes away after a season", async () => {
  const { server, start } = bench;
  const { id } = await start("helper");
  const { system } = server.database;
  await system.update(tokens).set({ expiresAt: sql`now() - interval '91 days'` }).where(eq(tokens.id, id));
  await cleanUp(server.services);
  expect(await system.$count(rows, eq(rows.id, id))).toBe(0);
});

test("a child that an agent started gets no key, which would open the credentials", async () => {
  const parent = await bench.start("helper");
  const agent = new Client(bench.server.url);
  const child = await agent.call(broker.child, { body: { token: parent.token, name: "Small" } });
  expect(child).not.toHaveProperty("key");
  expect((await refused(agent.call(broker.open, { body: { proof: child.token, token: child.token } }))).code).toBe(
    "not_signed_in",
  );
});

describe("on the command line", () => {
  let cli: ReturnType<typeof commandLine>;
  let laptop: string;
  beforeAll(async () => {
    const { boss, server, api, project, from, folder } = bench;
    const credential = { type: "bearer", value: from("API_KEY") };
    const { id } = await bench.service("here", { settings: { hosts: [api.here], credential } });
    const { items } = await boss.call(agentServices.list, { project });
    const skill = await boss.call(contract.skills.create, {
      project,
      body: { name: "refunds", description: "How refunds are done", text: "Ask first." },
    });
    const ids = [id, items.find(({ name }) => name === "shop-api")!.id];
    await bench.bundle("terminal", ids, { skills: [skill.id], variables: { GREETING: "hello" } });
    const trust = pathTo(folder, "shop.pem");
    await Bun.write(trust, api.trust);
    const { token } = await boss.call(contract.tokens.create, { body: { name: "Laptop", days: 30 } });
    laptop = token;
    cli = commandLine(server.url, { HIRZ_TOKEN: token, NODE_EXTRA_CA_CERTS: trust, HIRZ_PROXY_ALLOW: api.here });
  });
  const talk = (url: string) => `curl -sS ${url}/v1/orders; echo; env; cat $HIRZ_SKILLS/refunds/SKILL.md; exit 7`;

  test("`hirz with` starts a program that can use a credential and finds it nowhere", async () => {
    const { api, key } = bench;
    const args = ["with", "terminal", "--task", "Look around", "--", "sh", "-c", talk(`https://${api.here}`)];
    const { out, problems, code } = await cli.run(args);
    expect({ code, problems }).toMatchObject({ code: 7 });
    expect(out).toContain('"url":"/v1/orders"');
    expect(api.seen.at(-1)!.headers.authorization).toBe(`Bearer ${key}`);
    expect(out).toContain("GREETING=hello");
    expect(out).toContain('description: "How refunds are done"');
    for (const secret of [key, laptop, "hzk_"]) expect(out + problems).not.toContain(secret);
    // The session is over with the program.
    expect((await running()).filter(({ name }) => name === "sh")).toEqual([]);
  });

  test("a program inside starts another one with less", async () => {
    const { api } = bench;
    const hirz = `${process.execPath} ${pathTo(import.meta.dir, "../../apps/cli/src/main.ts")}`;
    const ask = (url: string) => `curl -s -o /dev/null -w "%{http_code} %{http_connect} " https://${url}/v1/small`;
    const program = `${ask(api.here)}; ${hirz} inside --child --only here -- sh -c '${ask(api.here)}; ${ask(api.host)}'`;
    const { out, problems } = await cli.run(["with", "terminal", "--", "sh", "-c", program]);
    expect({ out, problems }).toMatchObject({ out: "200 200 200 200 403 200 " });
  });

  test("they are listed with what they asked for, and stopped", async () => {
    const { api } = bench;
    const args = [
      "with",
      "terminal",
      "--name",
      "Long",
      "--",
      "sh",
      "-c",
      `curl -s https://${api.here}/v1/long; sleep 60`,
    ];
    const child = cli.start(args);
    const one = await until(async () => (await running()).find(({ name, requests }) => name === "Long" && requests));
    expect((await cli.run(["sessions"])).out).toContain("Long");
    expect((await cli.run(["sessions", one.id])).out).toContain(`${api.here}/v1/long`);
    expect((await cli.run(["sessions", "--bundles"])).out).toContain("terminal");
    expect((await cli.run(["stop", one.id])).out).toBe("Stopped 1.\n");
    expect((await running()).some(({ id }) => id === one.id)).toBe(false);
    child.kill();
    await child.exited;
  }, 20_000);

  test("a session for somewhere else is shown once, and only when it was asked for", async () => {
    expect((await cli.run(["start", "terminal"])).code).toBe(2);
    const { out } = await cli.run(["start", "terminal", "--for", "10m", "--reveal"]);
    expect(out).toMatch(/^hzn_\S+\n$/);
    const answer = await bench.curl(out.trim(), `https://${bench.api.here}/v1/far`);
    expect(answer.status).toBe(200);
    const missing = await cli.run(["with", "nothing", "--", "true"]);
    expect(missing).toMatchObject({ code: 5, problems: expect.stringContaining("hirz sessions --bundles") });
  });
});
