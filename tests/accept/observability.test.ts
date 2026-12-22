import { expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { Client } from "pg";
import { collector, plant, spill } from "../support/canaries";
import { owner, refused, testServer } from "../support/server";

const place = { environment: "dev" };

test("health says that the process lives, and ready that it can answer", async () => {
  const server = await testServer();
  const client = server.client();
  expect((await client.fetch("/health")).status).toBe(200);
  expect((await client.fetch("/ready")).status).toBe(200);
  await server.stop();
});

test("metrics are closed until a token is set, then count requests by route and never by name", async () => {
  const closed = await testServer();
  expect((await closed.client().fetch("/metrics")).status).toBe(404);
  await closed.stop();
  const token = "a-metrics-token-0123456789";
  const server = await testServer({ HIRZ_METRICS_TOKEN: token });
  const boss = await owner(server);
  await boss.call(contract.projects.create, { body: { name: "Shop" } });
  await boss.call(contract.projects.get, { project: "shop" });
  const visitor = server.client();
  expect((await visitor.fetch("/metrics")).status).toBe(401);
  expect((await visitor.fetch("/metrics", { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
  const text = await (await visitor.fetch("/metrics", { headers: { authorization: `Bearer ${token}` } })).text();
  expect(text).toContain(
    'hirz_request_seconds_count{method="GET",route="/v1/projects/:project",status="200",outcome="ok"} 1',
  );
  expect(text).toContain("hirz_database_waiting 0");
  expect(text).not.toContain("shop");
  await server.stop();
});

test("a request continues the trace of its caller, and its log lines carry the same trace", async () => {
  const server = await testServer();
  const boss = await owner(server);
  const trace = "4bf92f3577b34da6a3ce929d0e0e4736";
  await boss.fetch("/v1/projects", { headers: { traceparent: `00-${trace}-00f067aa0ba902b7-01` } });
  await server.services.telemetry.flush();
  const spans = collector()
    .bodies.filter((body) => body.includes("resourceSpans"))
    .flatMap((body) => JSON.parse(body).resourceSpans[0].scopeSpans[0].spans);
  const span = spans.find((item) => item.traceId === trace);
  expect(span).toMatchObject({
    name: "GET /v1/projects",
    parentSpanId: "00f067aa0ba902b7",
    kind: 2,
    status: { code: 0 },
  });
  expect(BigInt(span.endTimeUnixNano)).toBeGreaterThan(BigInt(span.startTimeUnixNano));
  await server.stop();
});

test("nothing that goes wrong takes a secret into a log, a trace or an error", async () => {
  const server = await testServer();
  const boss = await owner(server);
  await boss.call(contract.projects.create, { body: { name: "Shop" } });
  const canary = (name: string) => plant(`canary-${name}-${crypto.randomUUID()}`);
  const send = (body: unknown, path = "/v1/projects/shop/secrets", headers = {}) =>
    boss.fetch(path, { method: "POST", body, headers });
  const answers: Response[] = [];
  // In a field that does not exist, with the wrong type, and in broken JSON.
  answers.push(await send({ ...place, secrets: [{ name: "not valid!", value: canary("name") }] }));
  answers.push(await send({ ...place, secrets: canary("type") }));
  answers.push(
    await fetch(`${server.url}/v1/projects/shop/secrets`, { method: "POST", body: `{"value":"${canary("json")}` }),
  );
  // In an address, in a search and in a token.
  answers.push(await boss.fetch(`/v1/projects/${canary("path")}/secrets?environment=dev`));
  answers.push(await boss.fetch(`/v1/nowhere/${canary("nowhere")}`));
  answers.push(
    await server.client().fetch("/v1/projects", { headers: { authorization: `Bearer ${canary("bearer")}` } }),
  );
  answers.push(await server.client().signIn("nobody@example.com", canary("password")));
  // The database refuses a row that holds it: its message repeats the parameters.
  const admin = new Client({ connectionString: server.database.url });
  await admin.connect();
  await admin.query("alter table secret_versions add constraint never check (false) not valid");
  await admin.end();
  const failed = await refused(
    boss.call(contract.secrets.write, {
      project: "shop",
      body: { ...place, secrets: [{ name: "KEY", value: canary("database") }] },
    }),
  );
  expect(failed.status).toBeGreaterThanOrEqual(400);
  // A bug that throws an error with the value in it, and one with an object around it.
  const { log, telemetry } = server.services;
  const inside = canary("inside");
  log.error("A job failed", {
    error: new Error("params: inside", { cause: { value: inside } }),
    secret: { password: inside },
  });
  for (const response of answers) {
    expect(response.status).toBeGreaterThanOrEqual(400);
    const text = await response.text();
    // The address that was asked for is the caller's own; it is not repeated either.
    spill([text]);
  }
  await telemetry.flush();
  expect(server.logs.length).toBeGreaterThan(10);
  expect(collector().bodies.join("").length).toBeGreaterThan(1000);
  await server.stop();
});

test("the search itself finds a value in every form it may take", async () => {
  const value = plant('canary "quoted" value/1');
  for (const text of [
    value,
    JSON.stringify({ value }),
    `?q=${encodeURIComponent(value)}`,
    Buffer.from(value).toString("base64"),
  ])
    expect(() => spill([text])).toThrow("left the server");
});
