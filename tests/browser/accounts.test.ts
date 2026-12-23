import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { contract } from "@hirz/contracts";
import type { Page } from "playwright-core";
import { runAccountSearch } from "../../apps/api/src/modules/accounts/searches";
import { runRotation } from "../../apps/api/src/modules/rotations/engine";
import { accessibilityProblems, sidewaysScroll, type TestBrowser, testBrowser } from "../support/browser";
import { until } from "../support/cli";
import { ask, customer } from "../support/customer";
import { desktop } from "../support/office";
import { join, owner } from "../support/server";
import { sshServer } from "../support/ssh-server";

/**
 * Accounts in the dashboard: a database, a server and a Windows screen are
 * opened in a real browser, over their real protocols, and played back.
 */
const { accounts, accountSearches, accountSessions, accountTemplates, connections, projects, rotations, secrets } =
  contract;
const project = "shop";
const pictures = process.env.PICTURES;
const sharp = pictures ? { deviceScaleFactor: 2 } : {};
let hirz: TestBrowser;
let me: Awaited<ReturnType<typeof owner>>;
let shop: Awaited<ReturnType<typeof customer>>;
let shell: Awaited<ReturnType<typeof sshServer>>;
let windows: Awaited<ReturnType<typeof desktop>>;
let role: string;
/** Users at the database server that go at the end. */
const made: string[] = [];

beforeAll(async () => {
  [hirz, shop, shell, windows] = await Promise.all([
    testBrowser({ HIRZ_ALLOW_PRIVATE_TARGETS: "true" }),
    customer(),
    sshServer(),
    desktop("administrator"),
  ]);
  me = await owner(hirz, "Lina");
  await me.call(projects.create, { body: { name: "Shop" } });
  role = `${shop.database}_lina`;
  made.push(role);
  await ask(
    shop.url,
    `create role ${role} login password 'correct horse battery'`,
    "drop table orders",
    "create table orders (id int, customer text, total numeric)",
    "insert into orders values (1, 'Omar', 25.50), (2, 'ليلى', 140), (3, 'Nour', 12.75)",
    `grant all on orders to ${role}`,
  );
  const { privateKey, settings } = shell;
  await me.call(secrets.write, {
    project,
    body: {
      environment: "prod",
      secrets: [
        { name: "WEB_KEY", value: privateKey },
        { name: "OFFICE_PASSWORD", value: windows.password },
      ],
    },
  });
  const source = (secret: string) => ({ environment: "prod", path: "/", secret });
  const add = (name: string, kind: "ssh" | "windows", own: object) =>
    me.call(accounts.create, { project, body: { name, kind, environment: "prod", settings: own as never } });
  await add("web-1", "ssh", { ...settings, privateKey: source("WEB_KEY") });
  await add("office", "windows", {
    ...{ host: "localhost", port: windows.port },
    ...{ username: "administrator", password: source("OFFICE_PASSWORD") },
  });
}, 240_000);
afterAll(async () => {
  await hirz?.stop();
  await Promise.all([shell?.stop(), windows?.stop()]);
  for (const name of made) await ask(shop.url, `drop owned by ${name}`, `drop role ${name}`).catch(() => undefined);
  await shop?.drop();
}, 60_000);

async function fine(page: Page, name: string) {
  await page.waitForTimeout(250);
  if (pictures) {
    mkdirSync(pictures, { recursive: true });
    await page.screenshot({ path: `${pictures}/${name}.png` });
  }
  expect([name, await accessibilityProblems(page)]).toEqual([name, []]);
  expect([name, await sidewaysScroll(page)]).toEqual([name, 0]);
  expect(hirz.problems.splice(0)).toEqual([]);
}
const at = `/projects/${project}/accounts`;
const newest = async (account: string) =>
  (await me.call(accountSessions.list, { project, query: { search: account, limit: 1 } })).items[0]!;

test("a database is added with a typed password, and asked in the page", async () => {
  const page = await hirz.open({ as: me, ...sharp });
  await page.goto(at);
  await page.getByText("web-1").waitFor();
  await page.getByRole("button", { name: "Add an account" }).click();
  await fine(page, "accounts-kinds");
  await page.getByRole("button", { name: "PostgreSQL" }).click();
  const dialog = page.getByRole("dialog");
  // In easy mode there is one place for a password, and none for where a name is kept.
  expect(await dialog.getByLabel("Kept in").count()).toBe(1);
  await dialog.getByRole("button", { name: /^More options/ }).click();
  await dialog.getByLabel("Name", { exact: true }).fill("shop-db");
  await dialog.getByLabel("Address").fill(shop.host);
  await dialog.getByLabel("Port").fill(String(shop.port));
  await dialog.getByLabel("Encrypt with TLS").click();
  await page.getByRole("option", { name: "No", exact: true }).click();
  await dialog.getByLabel("User name").first().fill(role);
  await dialog.getByLabel("Password").first().fill("wrong");
  await dialog.getByLabel("Database", { exact: true }).fill(shop.database);
  const send = dialog.getByRole("button", { name: "Try and add" });
  await send.click();
  const refusal = dialog.getByText("password authentication failed");
  await refusal.waitFor();
  // The form is longer than the screen, and still nobody misses why it was refused.
  await until(() =>
    refusal.evaluate((box) => {
      const { x, y, width, height } = box.getBoundingClientRect();
      return document.elementFromPoint(x + width / 2, y + height / 2) === box;
    }),
  );
  await dialog.getByLabel("Password").first().fill("correct horse battery");
  await fine(page, "accounts-add");
  await send.click();
  await page.getByText("One can sign in at shop-db.").waitFor();
  const { items } = await me.call(secrets.list, { project, query: { environment: "prod", path: "/" } });
  expect(items.map(({ name }) => name).toSorted()).toEqual(["OFFICE_PASSWORD", "SHOP_DB_PASSWORD", "WEB_KEY"]);
  await fine(page, "accounts-list");

  await page.getByRole("button", { name: "Connect to shop-db" }).click();
  const box = page.getByLabel("Command", { exact: true });
  await box.fill("select * from orders order by id");
  await box.press("Control+Enter");
  await page.getByRole("cell", { name: "ليلى" }).waitFor();
  await page.getByText("3 rows").waitFor();
  await box.fill("select * from no_such_table");
  await box.press("Control+Enter");
  await page.getByText('relation "no_such_table" does not exist').waitFor();
  await fine(page, "accounts-sql");
  await page.getByRole("button", { name: "End session" }).click();
  await page.getByRole("tab", { name: "Sessions" }).click();
  await page.getByRole("button", { name: "shop-db", exact: true }).click();
  await page.getByRole("dialog").getByText("select * from orders order by id").waitFor();
  await page.getByRole("dialog").getByRole("cell", { name: "ليلى" }).waitFor();
  await fine(page, "accounts-sql-recording");
  expect((await newest("shop-db")).ended?.why).toBe("closed");
  const { items: ends } = await me.call(contract.audit.list, { query: { action: "accountSessions.end" } });
  expect(ends.map(({ outcome }) => outcome)).toEqual(["allowed"]);
}, 120_000);

test("where every change needs a yes, the password waits for it and the form says so", async () => {
  const { policies, requests } = contract;
  const nour = await join(hirz, me, "Nour");
  await me.call(projects.grant, { project, body: { principal: { kind: "user", id: nour.person.id }, role: "admin" } });
  const policy = await me.call(policies.create, {
    project,
    body: {
      ...{ kind: "change", name: "Two pairs of eyes", environments: ["staging"] },
      steps: [{ approvers: [{ kind: "user", id: nour.person.id }], needed: 1 }],
    } as never,
  });
  const page = await hirz.open({ as: me, ...sharp });
  await page.goto(at);
  await page.getByRole("button", { name: "Add an account" }).click();
  await page.getByRole("button", { name: "PostgreSQL" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("guarded-db");
  await dialog.getByRole("combobox", { name: "Environment" }).click();
  await page.getByRole("option", { name: "Staging" }).click();
  await dialog.getByRole("button", { name: /^More options/ }).click();
  await dialog.getByLabel("Address").fill(shop.host);
  await dialog.getByLabel("Port").fill(String(shop.port));
  await dialog.getByLabel("Encrypt with TLS").click();
  await page.getByRole("option", { name: "No", exact: true }).click();
  await dialog.getByLabel("User name").first().fill(role);
  await dialog.getByLabel("Password").first().fill("correct horse battery");
  await dialog.getByLabel("Database", { exact: true }).fill(shop.database);
  const send = dialog.getByRole("button", { name: "Try and add" });
  await send.click();
  const waits = dialog.getByText("the password waits under Requests");
  await waits.waitFor();
  await fine(page, "accounts-waits");
  // Too early: it says the same, and nobody is asked twice.
  await send.click();
  await until(async () => (await send.getAttribute("aria-busy")) !== "true" && (await send.isEnabled()));
  await waits.waitFor();
  expect(await dialog.getByText("was not found").count()).toBe(0);
  const open = (await nour.call(requests.list, { query: { state: "open" } })).items;
  expect(open.length).toBe(1);
  await nour.call(requests.review, { project, request: open[0]!.id, body: { decision: "approve" } });
  await send.click();
  await page.getByText("One can sign in at guarded-db.").waitFor();
  expect(hirz.problems.splice(0)).toEqual([]);
  await me.call(accounts.delete, { project, account: "guarded-db" });
  await me.call(policies.delete, { project, policy: policy.id });
  await page.context().close();
}, 120_000);

const rows = (page: Page) => page.locator(".xterm-rows").first();
test("a terminal at a server, and its recording", async () => {
  const page = await hirz.open({ as: me, ...sharp });
  await page.goto(at);
  await page.getByRole("button", { name: "Connect to web-1" }).click();
  await until(async () => /\$ *$/.test((await rows(page).textContent())!.trimEnd()));
  await page.keyboard.type("echo answer-$((40+2)); uname -s; ls --color=always /");
  await page.keyboard.press("Enter");
  await until(async () => (await rows(page).textContent())!.includes("answer-42"));
  await fine(page, "accounts-terminal");
  // Whoever goes elsewhere ends it.
  await page.getByRole("link", { name: "Secrets", exact: true }).click();
  await until(async () => (await newest("web-1")).state === "ended");
  await page.goto(`${at}?view=sessions&session=${(await newest("web-1")).id}`);
  await page.getByRole("dialog").getByRole("button", { name: "Pause" }).waitFor();
  await until(async () => (await rows(page).textContent())!.includes("answer-42"), 30);
  await fine(page, "accounts-terminal-recording");
}, 120_000);

test("the screen of a Windows server, and its recording", async () => {
  const page = await hirz.open({ as: me, viewport: { width: 1400, height: 900 }, ...sharp });
  await page.goto(at);
  await page.getByRole("button", { name: "Connect to office" }).click();
  const canvas = page.getByRole("application");
  await until(async () => Number(await canvas.getAttribute("width")) >= 640);
  /** How the middle of the picture looks. Nothing was drawn as long as it is empty. */
  const colour = (which: string) =>
    page.evaluate((which) => {
      const canvas = document.querySelector<HTMLCanvasElement>(which);
      if (!canvas?.width) return "";
      return [...canvas.getContext("2d")!.getImageData(canvas.width - 20, 200, 1, 1).data].join();
    }, which);
  await until(async () => (await colour("canvas")) === "51,102,153,255");
  await canvas.click({ position: { x: 300, y: 250 } });
  await page.keyboard.type("cd /tmp; mkdir from-the-browser; ls");
  await page.keyboard.press("Enter");
  await until(async () => (await windows.sh("ls /tmp")).includes("from-the-browser"));
  await Bun.sleep(500);
  await fine(page, "accounts-windows");
  await page.getByRole("button", { name: "End session" }).click();
  await page.getByRole("tab", { name: "Sessions" }).click();
  await page.getByRole("button", { name: "office", exact: true }).click();
  await until(async () => (await colour("[role=dialog] canvas")) === "51,102,153,255", 30);
  await Bun.sleep(3000);
  await fine(page, "accounts-windows-recording");
}, 120_000);

test("rules, found accounts, and whoever has no right yet", async () => {
  const page = await hirz.open({ as: me, ...sharp });
  await page.goto(`${at}?view=templates`);
  await page.getByRole("button", { name: "New rules" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Careful");
  await dialog.getByLabel("Longest session, in minutes").fill("30");
  await dialog.getByRole("switch", { name: "Ask for a reason" }).click();
  await dialog.getByRole("button", { name: /^More options/ }).click();
  await dialog.getByLabel("These commands never pass").fill("DROP *\nTRUNCATE *");
  await fine(page, "accounts-rules-form");
  await dialog.getByRole("button", { name: "Save" }).click();
  await page.getByText("2 commands never pass").waitFor();
  await fine(page, "accounts-rules");
  const careful = (await me.call(accountTemplates.list, { project })).items.find(({ name }) => name === "Careful")!;
  await me.call(accounts.update, { project, account: "shop-db", body: { template: careful.id } });

  const { id: connection } = await me.call(connections.create, {
    body: { kind: "postgresql", name: "Shop database", settings: shop.settings },
  });
  await page.goto(`${at}?view=found`);
  await page.getByRole("button", { name: "Search a place" }).click();
  await page.getByRole("button", { name: "Search now" }).click();
  const search = await until(async () =>
    (await me.call(accountSearches.list, { project })).items.find((one) => one.connection.id === connection),
  );
  await runAccountSearch(hirz.services, { id: search.id });
  await page.getByLabel("Search the names").fill(role);
  await page.locator("tbody").getByText("Looked after here").waitFor();
  await fine(page, "accounts-found");

  const nour = await join(hirz, me, "Nour");
  await me.call(projects.grant, { project, body: { principal: { kind: "user", id: nour.person.id }, role: "viewer" } });
  const visitor = await hirz.open({
    as: nour,
    language: "ar",
    viewport: { width: 390, height: 844 },
    ...sharp,
  });
  await visitor.goto(at);
  await visitor.getByRole("button", { name: "اطلب الوصول" }).first().waitFor();
  await fine(visitor, "accounts-visitor-ar");
  await visitor.getByRole("button", { name: "اطلب الوصول" }).first().click();
  await visitor.getByRole("dialog").getByText("فتح الخوادم وقواعد البيانات").waitFor();
}, 120_000);

test("in Arabic and in the dark, with a reason and a refused command", async () => {
  const page = await hirz.open({ as: me, language: "ar", theme: "dark", ...sharp });
  await page.goto(at);
  await page.getByRole("button", { name: /^الاتصال بـ.*shop-db/ }).click();
  await page.getByLabel("السبب").fill("شكوى زبون رقم 118");
  await page.getByRole("button", { name: "اتصال", exact: true }).click();
  const box = page.getByLabel("الأمر", { exact: true });
  await box.fill("drop table orders");
  await box.press("Control+Enter");
  await page.getByText("لم يمر").waitFor();
  await box.fill("select customer, total from orders order by total desc");
  await box.press("Control+Enter");
  await page.getByRole("cell", { name: "ليلى" }).waitFor();
  await fine(page, "accounts-sql-ar");
  // Somebody else ends it, and the page says so at once.
  await me.call(accountSessions.end, { project, session: (await newest("shop-db")).id });
  await page.getByText(/انتهت الجلسة|أوقف أحدهم هذه الجلسة/).waitFor();
  await page.getByRole("button", { name: "العودة إلى الحسابات" }).click();
  await page.getByRole("tab", { name: "الجلسات" }).click();
  await page.getByText("شكوى زبون رقم 118").waitFor();
  await fine(page, "accounts-sessions-ar");
}, 120_000);

test("a password that may be seen, and a session that somebody watches and stops", async () => {
  // What is shown has to be changed afterwards, so it comes from a rotation.
  const twins = ["blue", "green"].map((name) => `${shop.database}_${name}`);
  for (const name of twins) await ask(shop.url, `create role ${name} login password 'x'`);
  made.push(...twins);
  const { items } = await me.call(connections.list, {});
  const { id: rotation } = await me.call(rotations.create, {
    project,
    body: {
      ...{ name: "Shop team", kind: "postgres-credentials", connection: items[0]!.id, environment: "staging" },
      settings: { accounts: twins },
    },
  });
  await runRotation(hirz.services, { id: rotation });
  await me.call(accountTemplates.create, { project, body: { name: "Shown", show: true } });
  await me.call(accounts.create, {
    project,
    body: {
      ...{ name: "shop-team", kind: "postgresql", environment: "staging" },
      settings: {
        ...{ host: shop.host, port: shop.port, database: shop.database, tls: "off" },
        username: { environment: "staging", path: "/", secret: "POSTGRES_USER" },
        password: { environment: "staging", path: "/", secret: "POSTGRES_PASSWORD" },
      },
    },
  });
  const page = await hirz.open({ as: me, ...sharp });
  await page.goto(at);
  await page.getByRole("button", { name: "More for shop-team" }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  await page.getByRole("dialog").getByRole("combobox", { name: "Rules" }).click();
  await page.getByRole("option", { name: "Shown" }).click();
  await fine(page, "accounts-edit");
  await page.getByRole("dialog").getByRole("button", { name: "Try and save" }).click();
  await page.getByText("One can sign in at shop-team.").waitFor();
  await page.getByRole("button", { name: "More for shop-team" }).click();
  await page.getByRole("menuitem", { name: "From my computer" }).click();
  await page.getByText("hirz connect shop-team", { exact: true }).waitFor();
  await fine(page, "accounts-from-computer");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Connect to shop-team" }).click();
  await page.getByRole("button", { name: "Show the password" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Show the password" }).click();
  await page.getByText("It works until this session ends.").waitFor();
  await fine(page, "accounts-shown");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "End session" }).click();
  await until(async () => (await newest("shop-team")).credential === "changing" || undefined);

  await page.getByRole("button", { name: "Connect to web-1" }).click();
  await until(async () => /\$ *$/.test((await rows(page).textContent())!.trimEnd()));

  const omar = await join(hirz, me, "Omar");
  await me.call(projects.grant, { project, body: { principal: { kind: "user", id: omar.person.id }, role: "admin" } });
  const other = await hirz.open({ as: omar, ...sharp });
  await other.goto(`${at}?view=sessions`);
  await other.getByRole("button", { name: "web-1", exact: true }).first().click();
  await until(async () => /\$ *$/.test((await rows(other).textContent())!.trimEnd()));
  await page.locator(".xterm").click();
  await page.keyboard.type("echo seen-$((1+1))");
  await page.keyboard.press("Enter");
  await until(async () => (await rows(other).textContent())!.includes("seen-2"));
  await fine(other, "accounts-watch");
  await other.getByRole("button", { name: "Stop this session" }).click();
  await page.getByText("Somebody stopped this session").waitFor();
  await fine(page, "accounts-stopped");
}, 120_000);
