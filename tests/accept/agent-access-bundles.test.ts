import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { contract } from "@hirz/contracts";
import { agentServices as serviceRows } from "@hirz/db";
import { eq } from "drizzle-orm";
import { type AgentBench, agentBench, canary } from "../support/agents";
import { until } from "../support/cli";
import { Client, join, refused } from "../support/server";

const { agentServices, bundles, skills, broker, secrets, projects, audit } = contract;
let bench: AgentBench;
beforeAll(async () => {
  bench = await agentBench();
}, 60_000);
afterAll(() => bench?.stop());

test("a change to a bundle applies to running sessions, and says so", async () => {
  const { boss, project, service, bundle, start, curl, url, write, from, api } = bench;
  const shop = await service("shop");
  const made = await bundle("helper", []);
  const { token } = await start("helper");
  const orders = `${url}/v1/orders`;
  const status = async () => (await curl(token, orders)).status;
  expect(await status()).toBe(403);
  const { sessions } = await boss.call(bundles.update, { project, bundle: made.id, body: { services: [shop.id] } });
  expect(sessions).toBe(1);
  await until(async () => (await status()) === 200, 3);

  const narrower = await boss.call(agentServices.update, {
    project,
    service: "shop",
    body: { settings: { ...shop.settings, methods: ["POST"] } },
  });
  expect(narrower.sessions).toBe(1);
  await until(async () => (await status()) === 403, 3);
  await boss.call(agentServices.update, { project, service: "shop", body: { settings: shop.settings } });
  await until(async () => (await status()) === 200, 3);

  // Another value of the same secret is used without anybody touching the service.
  const other = canary();
  await write({ OTHER_KEY: other });
  await boss.call(agentServices.update, {
    project,
    service: "shop",
    body: { settings: { ...shop.settings, credential: { type: "bearer", value: from("OTHER_KEY") } } },
  });
  await until(async () => {
    await curl(token, orders);
    return api.seen.at(-1)!.headers.authorization === `Bearer ${other}`;
  }, 3);

  const { sessions: gone } = await boss.call(agentServices.delete, { project, service: "shop" });
  expect(gone).toBe(1);
  await until(async () => (await status()) === 403, 3);
  expect((await boss.call(bundles.delete, { project, bundle: "helper" })).sessions).toBe(1);
  await until(async () => (await curl(token, orders)).error.includes("407"), 3);
  const { items } = await boss.call(audit.list, { query: { action: "bundles.update" } });
  expect(items[0]).toMatchObject({ target: "helper", details: { services: ["shop"], sessions: 1 } });
}, 30_000);

test("a new value of a secret reaches agents that run, and a missing one is named", async () => {
  const { boss, project, service, bundle, start, curl, url, write, from, api } = bench;
  await write({ ROLLING: canary() });
  const { id } = await service("rolling", {
    settings: {
      hosts: [api.host],
      credential: { type: "bearer", header: "x-api-key", prefix: "", value: from("ROLLING") },
    },
  });
  await bundle("rolling", [id]);
  const { token } = await start("rolling");
  await curl(token, `${url}/v1/a`);
  const next = canary();
  await write({ ROLLING: next });
  // Without a refusal it is read again after half a minute, and a new session has it at once.
  const { token: newer } = await start("rolling");
  await curl(newer, `${url}/v1/b`);
  expect(api.seen.at(-1)!.headers["x-api-key"]).toBe(next);

  await boss.call(secrets.delete, { project, body: { environment: "dev", names: ["ROLLING"] } });
  expect((await boss.call(agentServices.check, { project, service: "rolling" })).problems[0]).toContain("ROLLING");
  const { token: last } = await start("rolling");
  const answer = await curl(last, `${url}/v1/c`);
  expect(answer.status).toBe(503);
  expect(answer.json).toMatchObject({ error: "service_unusable", service: "rolling" });
  expect(answer.json.message).toContain("ROLLING");
});

test("whoever sets a service up has to be allowed to read its credential", async () => {
  const { boss, project, server, service, bundle, start, curl, url, write, from, api } = bench;
  const secret = canary();
  await write({ LIVE_KEY: secret }, "prod");
  await write({ WAY: "plain" });
  const mia = await join(server, boss, "Mia");
  await boss.call(contract.organizations.createRole, {
    body: {
      ...{ slug: "agents-dev", name: "Agents in dev", description: "", scope: "project" },
      rules: [
        { effect: "allow", actions: ["project.read", "bundles.read", "bundles.manage"] },
        { effect: "allow", actions: ["secrets.read", "secrets.list", "secrets.write"], environments: ["dev"] },
      ],
    },
  });
  await boss.call(projects.grant, {
    project,
    body: { principal: { kind: "user", id: mia.person.id }, role: "agents-dev" },
  });
  const settings = (name: string, environment: string) => ({
    hosts: [api.host],
    credential: { type: "bearer", value: from(name, environment) },
  });
  const hers = { project, body: { name: "hers", kind: "http" as const, settings: settings("LIVE_KEY", "prod") } };
  expect((await refused(mia.call(agentServices.create, hers))).code).toBe("not_allowed");

  // The address of a service that is there may not be bent either.
  await service("live", { settings: settings("LIVE_KEY", "prod") });
  const bend = { hosts: ["evil.example.com"], credential: settings("LIVE_KEY", "prod").credential };
  expect(
    (await refused(mia.call(agentServices.update, { project, service: "live", body: { settings: bend } }))).code,
  ).toBe("not_allowed");

  // Nor can somebody lead it to another value later, by what a secret of theirs refers to.
  const { id } = await service("way", { settings: settings("WAY", "dev") });
  await bundle("way", [id]);
  await mia.call(secrets.write, {
    project,
    body: { environment: "dev", secrets: [{ name: "WAY", value: "$" + "{prod.LIVE_KEY}" }] },
  });
  const before = api.seen.length;
  const { token } = await start("way");
  const answer = await curl(token, `${url}/v1/x`);
  expect(answer.status).toBe(503);
  expect(answer.json.message).toContain("save this again");
  expect(answer.body).not.toContain(secret);
  expect(api.seen.length).toBe(before);
});

test("variables and shared skills come along, and hold no credential", async () => {
  const { boss, project, service, bundle, start, server, key } = bench;
  const { id } = await service("with-words", {
    variables: { SHOP_KEY: "{token}", SHOP_URL: "{with-words.direct}", A: "service" },
  });
  const skill = await boss.call(skills.create, {
    project,
    body: { name: "release", description: "How we release", text: "# Release\n\nTag it." },
  });
  await bundle("words", [id], { skills: [skill.id], variables: { A: "bundle", B: "2" } });
  const { token } = await start("words", { task: "Release" });
  const said = await new Client(server.url).call(broker.setUp, { body: { token } });
  expect(said).toMatchObject({
    task: "Release",
    variables: { A: "bundle", B: "2", SHOP_KEY: "{token}" },
    services: [{ name: "with-words", kind: "http", asks: false }],
    skills: [{ name: "release", text: "# Release\n\nTag it." }],
  });
  expect(JSON.stringify(said)).not.toContain(key);
  await boss.call(skills.update, { project, skill: "release", body: { text: "New" } });
  expect((await boss.call(skills.list, { project })).items[0]!.text).toBe("New");
});

test("a hook decides about each request, and only a clear yes counts", async () => {
  const { boss, project, service, bundle, start, curl, url, api } = bench;
  const asked: { body: any; headers: Headers }[] = [];
  let say: () => Response = () => Response.json({ decision: "allow" });
  const judge = Bun.serve({
    port: 0,
    async fetch(request) {
      asked.push({ body: await request.json(), headers: request.headers });
      return say();
    },
  });
  try {
    const { id, hookKey } = await service("judged", { hook: { url: judge.url.href, methods: ["POST"] } });
    expect(hookKey).toStartWith("whsec_");
    await bundle("judged", [id]);
    const { token } = await start("judged");
    const send = (...more: string[]) => curl(token, `${url}/v1/pay`, "-d", "amount=5", ...more);
    expect((await send()).status).toBe(200);
    expect(asked[0]!.body).toMatchObject({
      session: { name: "Agent" },
      service: { name: "judged" },
      request: { method: "POST", host: "api.shop.test", path: "/v1/pay", body: "amount=5" },
    });
    const { headers, body } = asked[0]!;
    const signed = `${headers.get("webhook-id")}.${headers.get("webhook-timestamp")}.${JSON.stringify(body)}`;
    const mac = createHmac("sha256", Buffer.from(hookKey!.slice(6), "base64"))
      .update(signed)
      .digest("base64");
    expect(headers.get("webhook-signature")).toBe(`v1,${mac}`);
    const count = api.seen.length;
    say = () => Response.json({ decision: "deny", message: "Not after six" });
    expect((await send()).json).toMatchObject({ error: "hook_denied", message: "Not after six" });
    for (const odd of [
      () => new Response("no", { status: 500 }),
      () => Response.json({ ok: true }),
      () => new Response("{"),
    ]) {
      say = odd;
      expect((await send()).status).toBe(503);
    }
    expect(api.seen.length).toBe(count);
    expect((await curl(token, `${url}/v1/pay`)).status).toBe(200);
  } finally {
    await judge.stop(true);
  }
  expect((await boss.call(agentServices.list, { project })).items.length).toBeGreaterThan(0);
});

test("names are taken once, and nothing of another project gets into a bundle", async () => {
  const { boss, project, service, bundle, server } = bench;
  const { id } = await service("own");
  expect((await refused(service("own"))).code).toBe("already_exists");
  expect((await refused(service("bad", { settings: { hosts: ["a b"] } }))).code).toBe("invalid_request");
  const { slug } = await boss.call(projects.create, { body: { name: "Elsewhere" } });
  expect((await refused(boss.call(bundles.create, { project: slug, body: { name: "x", services: [id] } }))).code).toBe(
    "not_found",
  );
  expect((await refused(bundle("x", [], { members: [{ kind: "group", id: crypto.randomUUID() }] }))).code).toBe(
    "not_found",
  );
  const viewer = await join(server, boss, "Viewer");
  await boss.call(projects.grant, {
    project,
    body: { principal: { kind: "user", id: viewer.person.id }, role: "viewer" },
  });
  expect((await viewer.call(bundles.list, { project })).items.length).toBeGreaterThan(0);
  expect((await refused(viewer.call(bundles.delete, { project, bundle: "way" }))).code).toBe("not_allowed");
  const kept = await server.database.system.select().from(serviceRows).where(eq(serviceRows.id, id));
  expect(JSON.stringify(kept)).not.toContain(bench.key);
});
