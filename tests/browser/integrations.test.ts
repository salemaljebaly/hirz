import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as inside } from "node:path";
import { contract } from "@hirz/contracts";
import type { Page } from "playwright-core";
import { deliverWebhooks } from "../../apps/api/src/modules/events/deliver";
import { runSync } from "../../apps/api/src/modules/syncs/engine";
import { accessibilityProblems, type TestBrowser, testBrowser } from "../support/browser";
import { join, owner } from "../support/server";
import { standIns } from "../support/services";
import { doppler } from "../support/services/doppler";
import type { StandIn } from "../support/services/stand-in";

let hirz: TestBrowser;
let me: Awaited<ReturnType<typeof owner>>;
let github: StandIn;
let heroku: StandIn;
let folder: string;
const received: { headers: Headers; body: { kind: string } }[] = [];
const old = doppler({
  environments: [
    { id: "dev", name: "Development" },
    { id: "prd", name: "Production" },
  ],
  configs: [
    { name: "dev", environment: "dev", root: true, secrets: { API_KEY: { raw: "one" }, PORT: { raw: "80" } } },
    { name: "prd", environment: "prd", root: true, secrets: { API_KEY: { raw: "two" } } },
  ],
});
const pictures = process.env.PICTURES;

beforeAll(async () => {
  hirz = await testBrowser({ HIRZ_ALLOW_PRIVATE_TARGETS: "true" });
  [github, heroku] = [await standIns.github!(), await standIns.heroku!()];
  const hook = async (request: Request) => {
    received.push({ headers: request.headers, body: await request.json() });
    return new Response("ok");
  };
  hirz.road.use({ routes: { ...github.routes, ...heroku.routes, ...old.routes, "hooks.example": hook } });
  me = await owner(hirz, "Lina");
  folder = await mkdtemp(inside(tmpdir(), "move-"));
}, 240_000);
afterAll(async () => {
  await hirz.stop();
  await rm(folder, { recursive: true, force: true });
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
const newProject = async (name: string) => {
  const { slug } = await me.call(contract.projects.create, { body: { name } });
  await me.call(contract.secrets.write, {
    project: slug,
    body: {
      environment: "prod",
      secrets: [
        { name: "API_KEY", value: "abc" },
        { name: "PORT", value: "80" },
      ],
    },
  });
  return slug;
};
const sharp = pictures ? { deviceScaleFactor: 2 } : {};

test("a service is connected and secrets go there after somebody has seen what would happen", async () => {
  const project = await newProject("Shop");
  const page = await hirz.open({ as: me, ...sharp });
  await page.goto("/connections");
  await page.getByRole("button", { name: "Connect a service" }).click();
  await fine(page, "connect-choose");
  await page.getByRole("searchbox", { name: "Find a service" }).fill("github");
  await page.getByRole("button", { name: "GitHub", exact: true }).click();
  await page.getByLabel("Token").fill("wrong");
  await page.getByRole("button", { name: "Try and connect" }).click();
  await page.getByRole("dialog").getByRole("alert").first().waitFor();
  await fine(page, "connect-refused");
  await page.getByLabel("Token").fill("github-token");
  await page.getByRole("button", { name: "Try and connect" }).click();
  await page.getByText("Signed in as octocat").waitFor();
  await fine(page, "connections-one");

  await page.goto(`/projects/${project}/syncs`);
  await page.getByRole("button", { name: "New sync" }).click();
  // What is connected comes first.
  const first = page.getByRole("dialog").getByRole("listitem").first();
  await first.getByText("Connected").waitFor();
  await fine(page, "sync-choose");
  await first.getByRole("button", { name: "GitHub" }).click();
  const owner_ = page.getByRole("combobox", { name: "Owner" });
  await owner_.click();
  await page.getByRole("option", { name: "acme" }).click();
  await page.getByRole("combobox", { name: "Repository" }).click();
  await page.getByRole("option", { name: "shop" }).click();
  await fine(page, "sync-form");
  await page.getByRole("button", { name: "See what happens" }).click();
  await page.getByRole("button", { name: "Start and write 2" }).waitFor();
  expect(github.there.values).toEqual({ SOMEBODY_ELSES: "theirs" });
  await fine(page, "sync-plan");
  await page.getByRole("button", { name: "Start and write 2" }).click();
  await page.getByText("It is on its way").waitFor();
  const { items } = await me.call(contract.syncs.list, { project });
  await runSync(hirz.services, { id: items[0]!.id });
  await page.getByText("In step", { exact: true }).waitFor();
  expect(github.there.values).toEqual({ SOMEBODY_ELSES: "theirs", API_KEY: "abc", PORT: "80" });
  await fine(page, "syncs");

  await page.getByRole("button", { name: "More for GitHub" }).click();
  await page.getByRole("menuitem", { name: "Last runs" }).click();
  await page.getByText("2 new:").waitFor();
  await fine(page, "sync-runs");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "More for GitHub" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await page.getByRole("checkbox", { name: "Also delete at GitHub what this sync made" }).click();
  await fine(page, "sync-remove");
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await page.getByText("Being removed").waitFor();
  await runSync(hirz.services, { id: items[0]!.id });
  await page.getByText("Secrets stay here for now").waitFor();
  expect(github.there.values).toEqual({ SOMEBODY_ELSES: "theirs" });
  await page.context().close();
}, 120_000);

test("what is at a service already is brought in before a sync begins, and all of it in Arabic", async () => {
  const project = await newProject("Orders");
  const page = await hirz.open({ as: me, language: "ar", advanced: true, ...sharp });
  await page.goto(`/projects/${project}/syncs`);
  await page.getByRole("button", { name: "مزامنة جديدة" }).click();
  await page.getByRole("searchbox", { name: "ابحث عن خدمة" }).fill("heroku");
  await page.getByRole("dialog").getByRole("button", { name: "Heroku" }).click();
  await page.getByRole("button", { name: "اربط Heroku" }).click();
  for (const [name, value] of Object.entries(heroku.connection[1])) {
    const label = { token: "الرمز" }[name];
    await page.getByLabel(label!, { exact: true }).fill(String(value));
  }
  await fine(page, "connect-inside-ar");
  await page.getByRole("button", { name: "جرّب واربط" }).click();
  const app = page.getByRole("combobox", { name: "التطبيق" });
  await app.waitFor();
  // The list can be passed by: what is typed counts too.
  await app.fill(String(heroku.target.app));
  await page.getByRole("option").first().click();
  await fine(page, "sync-form-ar");
  await page.getByRole("button", { name: "شاهد ما سيحدث" }).click();
  await page.getByText("سر واحد في Heroku غير موجود هنا.").waitFor();
  await fine(page, "sync-plan-ar");
  await page.getByRole("button", { name: "اجلبها" }).click();
  await page.getByRole("dialog").last().getByRole("button", { name: "اجلبها" }).click();
  await page.getByText("وصل سر واحد").waitFor();
  const { items } = await me.call(contract.secrets.list, { project, query: { environment: "prod" } });
  expect(items.map(({ name }) => name).sort()).toEqual(["API_KEY", "PORT", "SOMEBODY_ELSES"]);
  await page.context().close();
}, 120_000);

test("a program is told about events, and the page shows them as they happen", async () => {
  const project = await newProject("Bills");
  const page = await hirz.open({ as: me, ...sharp });
  await page.goto(`/projects/${project}/events`);
  await page.getByText("Lina changed 2 secrets in prod").waitFor();
  await page.getByRole("tab", { name: "Webhooks and channels" }).click();
  await page.getByRole("button", { name: "Tell somebody" }).click();
  await page.getByLabel("Address").fill("https://hooks.example/in");
  await fine(page, "webhook-form");
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByText(/^whsec_/).waitFor();
  await fine(page, "webhook-key");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Test", exact: true }).click();
  await page.getByText("The test arrived").waitFor();
  await me.call(contract.secrets.write, {
    project,
    body: { environment: "dev", secrets: [{ name: "FRESH", value: "1" }] },
  });
  await deliverWebhooks(hirz.services, {});
  expect(received.map(({ body }) => body.kind)).toEqual(["webhook.test", "secrets.changed"]);
  await page.getByRole("button", { name: "More for A program" }).click();
  await page.getByRole("menuitem", { name: "Last tries" }).click();
  await page.getByText("Secrets changed").waitFor();
  await page.getByRole("button", { name: "Send from here again" }).first().click();
  await page.getByText("They are sent again").waitFor();
  await fine(page, "webhook-tries");
  await deliverWebhooks(hirz.services, {});
  expect(received).toHaveLength(3);
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: "What happened" }).click();
  await page.getByText("Lina changed one secret in dev").waitFor();
  await fine(page, "events");
  await page.context().close();
}, 120_000);

test("the bell shows what somebody was told, and what comes by mail is chosen", async () => {
  const project = await newProject("Payroll");
  const omar = await join(hirz, me, "Omar");
  await me.call(contract.projects.grant, {
    project,
    body: { principal: { kind: "user", id: omar.person.id }, role: "viewer" },
  });
  await me.call(contract.policies.create, {
    project,
    body: {
      kind: "access",
      name: "On call",
      environments: ["prod"],
      steps: [{ approvers: [{ kind: "user", id: me.person.id }], needed: 1 }],
    },
  });
  await omar.call(contract.requests.ask, {
    project,
    body: { environment: "prod", actions: ["secrets.read"], hours: 8, reason: "Payday" },
  });
  const page = await hirz.open({ as: me, ...sharp });
  await page.goto("/");
  await page.getByRole("button", { name: "Notices, 1 new" }).click();
  const notice = page.getByRole("link", { name: "Omar asks for access to Payroll" });
  await notice.waitFor();
  await fine(page, "notices");
  await notice.click();
  await page.waitForURL(/\/requests\/payroll\//);
  await page.getByRole("button", { name: "Notices", exact: true }).click();
  await page.getByRole("link", { name: "Choose what also comes by mail" }).click();
  await page.getByRole("switch", { name: "Somebody needs my approval" }).click();
  const settings = () => me.call(contract.notices.settings, {});
  while (!(await settings()).withoutMail.length) await Bun.sleep(50);
  expect(await settings()).toEqual({ withoutMail: ["request-open"] });
  await fine(page, "mails");

  // Mails are written in the language of the dashboard.
  const arabic = await hirz.open({ as: omar, language: "ar" });
  await arabic.goto("/");
  await arabic.getByRole("button", { name: "الإشعارات" }).waitFor();
  await arabic.waitForLoadState("networkidle");
  const { items } = await me.call(contract.requests.list, {});
  await me.call(contract.requests.review, {
    project,
    request: items[0]!.id,
    body: { decision: "approve" },
  });
  await arabic.reload();
  await arabic.getByRole("button", { name: "الإشعارات، 1 جديد" }).waitFor();
  await arabic.context().close();
  await page.context().close();
}, 120_000);

test("a folder of .env files becomes a project, and every value is compared", async () => {
  await Bun.write(`${folder}/kiosk/.env`, "PORT=80\nURL=http://localhost:${PORT}\n");
  await Bun.write(`${folder}/kiosk/.env.production`, "PORT=443\n");
  await Bun.write(`${folder}/kiosk/api/.env`, "TOKEN='s3cret'\n");
  await Bun.write(`${folder}/kiosk/.env.example`, "PORT=\n");
  await Bun.write(`${folder}/kiosk/node_modules/x/.env`, "NOT=mine\n");
  await Bun.write(`${folder}/kiosk/readme.md`, "Nothing here");
  const page = await hirz.open({ as: me, ...sharp });
  await page.goto("/");
  await page.getByRole("link", { name: "Move here" }).click();
  await fine(page, "migrate-choose");
  await page.getByRole("button", { name: ".env files" }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Choose a folder" }).click();
  await (await chooser).setFiles(`${folder}/kiosk`);
  await page.getByText("api/.env").waitFor();
  expect(await page.getByText("node_modules").count()).toBe(0);
  expect(await page.getByLabel("Name of the project").inputValue()).toBe("kiosk");
  await fine(page, "migrate-files");
  await page.getByRole("button", { name: "See what would happen" }).click();
  await page.getByText("A new project called kiosk").waitFor();
  await page.getByText("Not a file with secrets, or only an example.").waitFor();
  await fine(page, "migrate-report");
  // One environment can stay behind, and be taken along again.
  await page.getByRole("checkbox", { name: "Production" }).click();
  await page.getByRole("button", { name: "Move 3 secrets" }).waitFor();
  await page.getByRole("checkbox", { name: "Production" }).click();
  await page.getByRole("button", { name: "Move 4 secrets" }).click();
  await page.getByText("Everything arrived.").waitFor();
  await page.getByText("3 compared, all equal").waitFor();
  await fine(page, "migrate-done");
  await page.getByRole("link", { name: "Open the project" }).click();
  await page.waitForURL("**/projects/kiosk");
  const url = { project: "kiosk", name: "URL", query: { environment: "dev", reveal: "true", resolve: "true" } };
  expect((await me.call(contract.secrets.get, url)).value).toBe("http://localhost:80");
  await page.context().close();
}, 120_000);

test("a whole project moves over from another tool, in Arabic", async () => {
  const page = await hirz.open({ as: me, language: "ar", ...sharp });
  await page.goto("/migrate");
  await page.getByRole("button", { name: "Doppler" }).click();
  await page.getByRole("button", { name: "اربط Doppler" }).click();
  await page.getByLabel("الرمز", { exact: true }).fill("dp.sa.test");
  await page.getByRole("button", { name: "جرّب واربط" }).click();
  await page.getByRole("combobox", { name: "المشروع" }).first().click();
  await page.getByRole("option", { name: "shop" }).click();
  await page.getByLabel("اسم المشروع").fill("المتجر");
  await fine(page, "migrate-source-ar");
  await page.getByRole("button", { name: "شاهد ما سيحدث" }).click();
  await page.getByRole("button", { name: "انقل 3 أسرار" }).waitFor();
  await fine(page, "migrate-report-ar");
  await page.getByRole("button", { name: "انقل 3 أسرار" }).click();
  await page.getByText("وصل كل شيء.").waitFor();
  await fine(page, "migrate-done-ar");
  await page.context().close();
}, 120_000);
