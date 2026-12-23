import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { agentAsks as rows } from "@hirz/db";
import { eq, sql } from "drizzle-orm";
import { type AgentBench, agentBench } from "../support/agents";
import { until } from "../support/cli";
import { Client, join, refused } from "../support/server";

const { agentAsks, notices, tokens, agentSessions, bundles, audit } = contract;
let bench: AgentBench;
let token: string;
beforeAll(async () => {
  bench = await agentBench();
  const { id } = await bench.service("bank", { ask: { methods: ["POST"], paths: ["/v1/refunds"] } });
  await bench.bundle("helper", [id]);
  token = (await bench.start("helper", { name: "Fixer", task: "Refund order 7" })).token;
}, 60_000);
afterAll(() => bench?.stop());
const refund = (body: string, ...more: string[]) =>
  bench.curl(token, `${bench.url}/v1/refunds?from=agent`, "-d", body, "-H", "content-type: application/json", ...more);
const open = () =>
  until(async () => (await bench.boss.call(agentAsks.list, { query: {} })).items.find((ask) => ask.state === "open"));
const decide = (ask: string, decision: "approve" | "refuse", note = "", client: Client = bench.boss) =>
  client.call(agentAsks.decide, { ask, body: { decision, note } });
const sent = () => bench.api.seen.filter(({ url }) => url.startsWith("/v1/refunds"));

test("the approval shows exactly what will be sent, and lets it through once", async () => {
  const { boss, key, curl, url, server } = bench;
  expect((await curl(token, `${url}/v1/refunds`)).status).toBe(200);
  const before = sent().length;
  const waiting = refund(`{"order":7,"amount":500}`, "-H", "x-reason: broken");
  const ask = await open();
  expect(ask).toMatchObject({
    title: "POST api.shop.test/v1/refunds",
    mayDecide: true,
    session: { name: "Fixer", task: "Refund order 7", holder: "Boss" },
  });
  const { request } = await boss.call(agentAsks.get, { ask: ask.id });
  expect(request).toMatchObject({
    method: "POST",
    url: `${url}/v1/refunds?from=agent`,
    body: `{"order":7,"amount":500}`,
    bodyIsText: true,
  });
  expect(request.headers).toContainEqual(["x-reason", "broken"]);
  expect(JSON.stringify(request)).not.toContain(key);
  expect(JSON.stringify(request)).not.toContain(token);
  expect(sent().length).toBe(before);

  await decide(ask.id, "approve");
  expect((await waiting).status).toBe(200);
  expect(sent().at(-1)).toMatchObject({
    body: `{"order":7,"amount":500}`,
    headers: { authorization: `Bearer ${key}` },
  });
  expect(sent().length).toBe(before + 1);
  expect((await boss.call(agentAsks.get, { ask: ask.id })).state).toBe("used");

  // The same again needs another yes.
  const again = refund(`{"order":7,"amount":500}`, "-H", "x-reason: broken");
  const next = await open();
  expect(next.id).not.toBe(ask.id);
  await decide(next.id, "refuse", "Once is enough");
  const answer = await again;
  expect(answer.status).toBe(403);
  expect(answer.json).toMatchObject({ error: "person_refused" });
  expect(answer.json.message).toContain("Once is enough");
  expect(sent().length).toBe(before + 1);
  const kept = await server.database.system.execute(sql`select a::text as all from agent_asks a`);
  expect(JSON.stringify(kept.rows)).not.toContain("broken");
  const { items } = await boss.call(audit.list, { query: { action: "agentAsks.decide" } });
  expect(items[0]!.details).toMatchObject({ decision: "refuse", note: "Once is enough" });
});

test("a changed request needs a new approval", async () => {
  const { boss, url, curl } = bench;
  const one = refund(`{"order":8,"amount":100}`);
  const ask = await open();
  await decide(ask.id, "approve");
  expect((await one).status).toBe(200);

  const first = refund(`{"order":9,"amount":100}`);
  const approved = await open();
  // Before the yes arrives the agent asks for something else as well.
  const changes = [
    refund(`{"order":9,"amount":10000}`),
    curl(
      token,
      `${url}/v1/refunds?from=boss`,
      "-d",
      `{"order":9,"amount":100}`,
      "-H",
      "content-type: application/json",
    ),
    refund(`{"order":9,"amount":100}`, "-H", "x-force: yes"),
  ];
  await until(async () => (await boss.call(agentAsks.list, { query: {} })).items.length === 4);
  await decide(approved.id, "approve");
  expect((await first).status).toBe(200);
  const { items } = await boss.call(agentAsks.list, { query: {} });
  expect(items).toHaveLength(3);
  for (const { id } of items) await decide(id, "refuse");
  for (const change of changes) expect((await change).status).toBe(403);
});

test("somebody who takes longer is waited for: the same request goes through later", async () => {
  const { boss, server } = bench;
  const { service: serviceId } = (
    await server.database.system.select({ service: rows.serviceId }).from(rows).limit(1)
  )[0]!;
  const request = {
    method: "POST",
    url: "https://x/v1/refunds",
    headers: [
      ["User-Agent", "a/1"],
      ["X-A", "1"],
    ] as [string, string][],
    body: "late",
    bodyIsText: true,
  };
  const { token: proof } = await boss.call(contract.proxies.create, { body: { name: "Second" } });
  const agent = new Client(server.url);
  const ask = (more: object = {}) =>
    agent.call(contract.broker.ask, {
      body: { proof, token, service: serviceId!, title: "Late", request: { ...request, ...more } },
    });
  const first = await ask();
  expect(first.state).toBe("open");
  expect((await ask()).id).toBe(first.id);
  await decide(first.id, "approve");
  // Another version of the same program is still the same request.
  expect(
    await ask({
      headers: [
        ["X-A", "1"],
        ["User-Agent", "a/2"],
      ],
    }),
  ).toMatchObject({ id: first.id, state: "approved" });
  expect((await ask()).id).not.toBe(first.id);
  const late = await open();
  await server.database.system
    .update(rows)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(rows.id, late.id));
  expect((await refused(decide(late.id, "approve"))).code).toBe("conflict");
  expect((await ask()).id).not.toBe(late.id);
  for (const { id } of (await boss.call(agentAsks.list, { query: {} })).items) await decide(id, "refuse");
});

test("only a named person decides, signed in to the dashboard", async () => {
  const { boss, server, service, bundle, start, curl, url, project } = bench;
  const [mia, leo] = [await join(server, boss, "Mia"), await join(server, boss, "Leo")];
  const { id } = await service("careful", {
    ask: { approvers: [{ kind: "user", id: mia.person.id }] },
    settings: { hosts: [bench.api.host] },
  });
  await bundle("careful", [id]);
  const session = await start("careful", { name: "Careful" });
  const waiting = curl(session.token, `${url}/v1/any`);
  const ask = await until(async () => (await mia.call(agentAsks.list, { query: {} })).items[0]);
  const notice = (await mia.call(notices.list, { query: {} })).items[0]!;
  expect(notice).toMatchObject({
    kind: "agent-asks",
    page: `/approvals/${ask.id}`,
    data: { agent: "Careful", title: "GET api.shop.test/v1/any" },
  });

  expect((await leo.call(agentAsks.list, { query: {} })).items).toEqual([]);
  expect((await refused(decide(ask.id, "approve", "", leo))).code).toBe("not_found");
  // The person whose agent it is sees the question, and somebody else decides.
  expect((await boss.call(agentAsks.get, { ask: ask.id })).mayDecide).toBe(false);
  expect((await refused(decide(ask.id, "approve"))).code).toBe("not_allowed");
  // A token of the right person could be in the hands of the agent.
  const program = new Client(server.url);
  program.token = (await mia.call(tokens.create, { body: { name: "Laptop", days: 1 } })).token;
  expect((await refused(decide(ask.id, "approve", "", program))).code).toBe("not_allowed");
  await decide(ask.id, "approve", "", mia);
  expect((await waiting).status).toBe(200);

  // What nobody has to decide on any more is closed.
  const left = curl(session.token, `${url}/v1/any`);
  await until(async () => (await mia.call(agentAsks.list, { query: {} })).items.length === 1);
  await boss.call(agentSessions.stop, { session: session.id });
  await left;
  expect((await mia.call(agentAsks.list, { query: {} })).items).toEqual([]);
  expect((await boss.call(bundles.list, { project })).items.length).toBe(2);
});
