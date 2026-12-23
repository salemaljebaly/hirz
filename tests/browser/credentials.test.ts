import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { testDatabaseUrl } from "@hirz/config";
import { contract } from "@hirz/contracts";
import { gatewayInstances } from "@hirz/db";
import type { Page } from "playwright-core";
import { checkDecoys } from "../../apps/api/src/modules/decoys/engine";
import { runRotation } from "../../apps/api/src/modules/rotations/engine";
import { accessibilityProblems, type TestBrowser, testBrowser } from "../support/browser";
import { ask, customer, fails } from "../support/customer";
import { join, owner } from "../support/server";
import { openaiProjects } from "../support/services/decoys";

let hirz: TestBrowser;
let me: Awaited<ReturnType<typeof owner>>;
let shop: Awaited<ReturnType<typeof customer>>;
let project: string;
const openai = openaiProjects();
const roles: string[] = [];
const pictures = process.env.PICTURES;
const sharp = pictures ? { deviceScaleFactor: 2 } : {};

beforeAll(async () => {
  [hirz, shop] = await Promise.all([testBrowser({ HIRZ_ALLOW_PRIVATE_TARGETS: "true" }), customer()]);
  hirz.road.use(openai);
  me = await owner(hirz, "Lina");
  project = (await me.call(contract.projects.create, { body: { name: "Shop" } })).slug;
  await me.call(contract.connections.create, {
    body: { kind: "postgresql", name: "Shop database", settings: shop.settings },
  });
  roles.push(...["blue", "green"].map((name) => `${shop.database}_${name}`));
  for (const name of roles) await ask(shop.url, `create role ${name} login password 'x'`);
}, 240_000);
afterAll(async () => {
  await hirz.stop();
  await shop.drop();
  for (const name of roles) await ask(testDatabaseUrl(), `drop role if exists ${name}`);
});

/** Nothing went wrong on the page, and what is open can be used by everybody. */
async function fine(page: Page, name: string) {
  await page.waitForTimeout(250);
  if (pictures) {
    mkdirSync(pictures, { recursive: true });
    await page.screenshot({ path: `${pictures}/${name}.png` });
  }
  expect([name, await accessibilityProblems(page)]).toEqual([name, []]);
  expect(hirz.problems.splice(0)).toEqual([]);
}
const secretsIn = async (environment: string, path = "/") => {
  const { items } = await me.call(contract.secrets.list, { project, query: { environment, path, reveal: "true" } });
  return Object.fromEntries(items.map(({ name, value }) => [name, value ?? ""]));
};
const asUser = (user: string, password: string) =>
  ask({ host: shop.host, port: shop.port, database: shop.database, user, password }, "select 1");

test("a database password changes on a schedule from the first minute", async () => {
  const page = await hirz.open({ as: me, ...sharp });
  await page.goto(`/projects/${project}/rotations`);
  await page.getByRole("button", { name: "New rotation" }).click();
  const first = page.getByRole("dialog").getByRole("listitem").first();
  await first.getByText("Connected").waitFor();
  await fine(page, "rotation-choose");
  await first.getByRole("button", { name: "PostgreSQL user" }).click();
  // The accounts come from the database itself, one after the other.
  for (const name of roles) {
    await page.getByRole("combobox", { name: "Accounts" }).click();
    await page.getByRole("option", { name, exact: true }).click();
    await page.getByRole("button", { name: `Remove ${name}` }).waitFor();
  }
  await page.getByRole("combobox", { name: "How often" }).click();
  await page.getByRole("option", { name: "7 days" }).click();
  await fine(page, "rotation-form");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  const [made] = (await me.call(contract.rotations.list, { project })).items;
  expect(made).toMatchObject({ days: 7, settings: { accounts: roles }, environment: "prod" });
  await runRotation(hirz.services, { id: made!.id });
  await page.getByText("last ").waitFor();
  const before = await secretsIn("prod");
  await asUser(before.POSTGRES_USER!, before.POSTGRES_PASSWORD!);
  await fine(page, "rotations-one");

  // It has leaked, so the old one ends as soon as there is another.
  await page.getByRole("button", { name: "Rotate now" }).click();
  await page.getByRole("checkbox", { name: "It has leaked: end the old one at once" }).click();
  await fine(page, "rotation-now");
  await page.getByRole("dialog").getByRole("button", { name: "Rotate now" }).click();
  await page.getByText("It is on its way").waitFor();
  await runRotation(hirz.services, { id: made!.id });
  await runRotation(hirz.services, { id: made!.id });
  const after = await secretsIn("prod");
  await asUser(after.POSTGRES_USER!, after.POSTGRES_PASSWORD!);
  expect(await fails(asUser(before.POSTGRES_USER!, before.POSTGRES_PASSWORD!))).not.toBe("");
  await page.getByRole("button", { name: "More for PostgreSQL user" }).click();
  await page.getByRole("menuitem", { name: "Last times" }).click();
  await page.getByText("New one made").nth(1).waitFor();
  await fine(page, "rotation-runs");
  await page.context().close();
}, 120_000);

test("somebody gets into the database for an hour and is out again with one button", async () => {
  const page = await hirz.open({ as: me, ...sharp });
  await page.goto(`/projects/${project}/dynamic`);
  await page.getByRole("button", { name: "New dynamic secret" }).click();
  await page.getByRole("searchbox", { name: "Find a service" }).fill("postgres");
  await page.getByRole("dialog").getByRole("button", { name: "PostgreSQL" }).click();
  await page.getByLabel("Name", { exact: true }).fill("orders");
  await fine(page, "dynamic-form");
  await page.getByRole("button", { name: "Try and make" }).click();
  await page.getByText("It works: orders").waitFor();

  await page.getByRole("button", { name: "Get one" }).click();
  await page.getByRole("dialog").getByRole("combobox").click();
  await page.getByRole("option", { name: "15 minutes" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Get one" }).click();
  await page.getByText("It is shown now and never again.").waitFor();
  const url = await page.getByRole("dialog").locator("pre").first().innerText();
  expect(await ask(url, "select * from orders")).toEqual([{ id: 1 }]);
  await fine(page, "dynamic-mine");
  await page.getByRole("button", { name: "I have copied it" }).click();
  expect(await page.content()).not.toContain(new URL(url).password);
  await page.getByRole("tab", { name: "In use" }).click();
  await page.getByText("Called").waitFor();
  await fine(page, "dynamic-leases");
  await page.getByRole("button", { name: "End", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "End", exact: true }).click();
  await page.getByText("Nobody has access now").waitFor();
  expect(await fails(ask(url, "select 1"))).not.toBe("");
  await page.context().close();
}, 120_000);

test("a decoy is planted in Arabic, and the page tells who tried it", async () => {
  await me.call(contract.connections.create, {
    body: { kind: "openai-admin", name: "OpenAI", settings: openai.connection[1] },
  });
  const page = await hirz.open({ as: me, language: "ar", ...sharp });
  await page.goto(`/projects/${project}/decoys`);
  await page.getByRole("button", { name: "ازرع فخًا" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "OpenAI key" }).click();
  await page.getByLabel("الاسم", { exact: true }).fill("مفتاح قديم");
  await fine(page, "decoy-form-ar");
  await page.getByRole("button", { name: "ازرعه" }).click();
  await page.getByText("هادئ").waitFor();
  const values = await secretsIn("dev");
  const base = values.OPENAI_BASE_URL!.replace(hirz.config.HIRZ_URL, hirz.url);
  const { status } = await fetch(`${base}/models`, { headers: { authorization: `Bearer ${values.OPENAI_API_KEY}` } });
  expect(status).toBe(401);
  await page.getByText("جُرّب مرة").waitFor({ timeout: 15_000 });
  await fine(page, "decoys-ar");
  await page.getByRole("button", { name: "من جرّبه" }).click();
  await page.getByText("GET /v1/models").waitFor();
  await fine(page, "decoy-uses-ar");
  await checkDecoys(hirz.services);
  await page.context().close();

  // Whoever may not know about decoys does not see that there is such a page.
  const omar = await join(hirz, me, "Omar");
  await me.call(contract.projects.grant, {
    project,
    body: { principal: { kind: "user", id: omar.person.id }, role: "developer" },
  });
  const other = await hirz.open({ as: omar });
  await other.goto(`/projects/${project}`);
  await other.getByRole("link", { name: "Dynamic secrets" }).waitFor();
  expect(await other.getByRole("link", { name: "Decoys" }).count()).toBe(0);
  await other.context().close();
}, 120_000);

test("a gateway gets its command, and connections may go through it", async () => {
  const page = await hirz.open({ as: me, ...sharp });
  await page.goto("/gateways");
  await page.getByRole("button", { name: "New gateway" }).click();
  await page.getByLabel("Name").fill("Office");
  await page.getByRole("button", { name: "Create" }).click();
  await page.getByText("Start it inside your network").waitFor();
  await fine(page, "gateway-start");
  const command = await page.getByRole("dialog").locator("pre").first().innerText();
  expect(command).toContain("hirz gateway --allow");
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByText("Never seen").waitFor();
  const token = /hzg_[\w-]+/.exec(command)![0];
  await me.call(contract.gateways.hello, {
    body: { token, name: "rack-1", version: "0.1.0", publicKey: btoa("k".repeat(32)), connected: true },
  });
  // What the relay writes down when the program calls it.
  await hirz.database.system.update(gatewayInstances).set({ relay: "http://here" });
  await page.getByText("online since").waitFor({ timeout: 15_000 });
  await page.getByText("Online", { exact: true }).waitFor({ timeout: 15_000 });
  await fine(page, "gateways-one");
  await page.goto("/connections");
  await page.getByRole("button", { name: "Edit" }).first().click();
  await page.getByRole("combobox", { name: "Way" }).click();
  await page.getByRole("option", { name: "Through Office" }).click();
  await fine(page, "connection-way");
  await page.context().close();
}, 120_000);
