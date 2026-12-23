import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { contract } from "@hirz/contracts";
import { type Client, join, owner, refused, type TestServer, testServer } from "../support/server";

const { secrets, projects, policies, requests } = contract;
let server: TestServer;
let me: Client;
const project = "shop";
const dev = { environment: "dev", path: "/" };
beforeAll(async () => {
  server = await testServer();
  me = await owner(server);
  await me.call(projects.create, { body: { name: "Shop" } });
}, 60_000);
afterAll(() => server.stop());

const bytes = randomBytes(3000);
const data = bytes.toString("base64");
const file = { name: "upload keystore.jks" };
const shown = { name: file.name, size: 3000 };
type Item = { name: string; value?: string; file?: { name: string }; comment?: string; newName?: string };
const write = (list: Item[], place = dev) => me.call(secrets.write, { project, body: { ...place, secrets: list } });
const get = (name: string, place = dev) => me.call(secrets.get, { project, name, query: { ...place, reveal: "true" } });

test("a file is kept with its name and size, and comes back the same", async () => {
  await write([{ name: "KEYSTORE", value: data, file }]);
  expect(await get("KEYSTORE")).toMatchObject({ value: data, file: shown });
  // A list shows what it is without opening it, and without its value.
  const { items } = await me.call(secrets.list, { project, query: dev });
  expect(items[0]).toMatchObject({ name: "KEYSTORE", value: null, file: shown });
});

test("it stays a file when something else about it changes, and is text again with a new text", async () => {
  await write([{ name: "KEYSTORE", comment: "From the old phone team" }]);
  await write([{ name: "KEYSTORE", newName: "SIGNING" }]);
  expect(await get("SIGNING")).toMatchObject({ value: data, file: shown, comment: "From the old phone team" });
  await write([{ name: "SIGNING", value: "just text" }]);
  expect(await get("SIGNING")).toMatchObject({ value: "just text", file: null });
  const { items } = await me.call(secrets.versions, { project, name: "SIGNING", query: dev });
  expect(items.map((one) => one.file)).toEqual([null, shown, shown, shown]);
  // Going back brings the file back.
  await me.call(secrets.restore, { project, name: "SIGNING", body: { ...dev, version: 1 } });
  expect(await get("SIGNING")).toMatchObject({ value: data, file: shown });
});

test("a move, a copy to other environments and a project copy keep it a file", async () => {
  await me.call(secrets.move, {
    project,
    body: { ...dev, names: ["SIGNING"], to: { environment: "dev", path: "/m" } },
  });
  expect(await get("SIGNING", { environment: "dev", path: "/m" })).toMatchObject({ value: data, file: shown });
  await me.call(contract.folders.replicate, { project, body: { from: "dev", path: "/m", to: ["prod"], apply: true } });
  expect(await get("SIGNING", { environment: "prod", path: "/m" })).toMatchObject({ value: data, file: shown });
});

test("what is not base64, an empty file and a name with a folder are refused, and the value is not repeated", async () => {
  for (const [value, name] of [
    ["not base64!", "a.jks"],
    ["", "a.jks"],
    ["YWJjZA", "a.jks"],
    [data, "../a.jks"],
    [data, "a\\b.jks"],
    [data, ".."],
  ] as const) {
    const problem = await refused(write([{ name: "BAD", value, file: { name } }]));
    expect([value.slice(0, 6), name, problem.status]).toEqual([value.slice(0, 6), name, 400]);
    if (value) expect(JSON.stringify(problem)).not.toContain(value);
  }
  expect((await refused(write([{ name: "BAD", file }]))).status).toBe(400);
});

test("on a protected path the request tells the name of the file, and what was approved is a file", async () => {
  const lead = await join(server, me, "Lead");
  await me.call(projects.grant, { project, body: { principal: { kind: "user", id: lead.person.id }, role: "admin" } });
  const steps = [{ approvers: [{ kind: "user" as const, id: lead.person.id }], needed: 1 }];
  await me.call(policies.create, { project, body: { kind: "change", name: "Prod", environments: ["prod"], steps } });
  const prod = { environment: "prod", path: "/" };
  const { request } = await write([{ name: "PROFILE", value: data, file }], prod);
  const { changes } = await lead.call(requests.get, { project, request: request! });
  expect(changes[0]).toMatchObject({ name: "PROFILE", files: { before: null, after: shown } });
  await lead.call(requests.review, { project, request: request!, body: { decision: "approve" } });
  expect(await get("PROFILE", prod)).toMatchObject({ value: data, file: shown });
});
