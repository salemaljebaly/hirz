import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { contract } from "@hirz/contracts";
import type { Page } from "playwright-core";
import { type AgentBench, agentBench } from "../support/agents";
import { accessibilityProblems, sidewaysScroll, type TestBrowser, testBrowser } from "../support/browser";
import { until } from "../support/cli";

const { agentServices, agentSessions, bundles } = contract;
let hirz: TestBrowser;
let bench: AgentBench;
const pictures = process.env.PICTURES;
const sharp = pictures ? { deviceScaleFactor: 2 } : {};

beforeAll(async () => {
  hirz = await testBrowser({ HIRZ_ALLOW_PRIVATE_TARGETS: "true" });
  bench = await agentBench({ server: hirz });
  await bench.write({ SHOP_TOKEN: bench.key }, "prod");
}, 240_000);
afterAll(async () => {
  await bench?.proxy.stop();
  bench?.api.stop();
  await hirz?.stop();
});
async function fine(page: Page, name: string) {
  await page.waitForTimeout(250);
  if (pictures) {
    mkdirSync(pictures, { recursive: true });
    await page.screenshot({ path: `${pictures}/${name}.png` });
  }
  expect([name, await accessibilityProblems(page)]).toEqual([name, []]);
  expect(await sidewaysScroll(page)).toBe(0);
  expect(hirz.problems.splice(0)).toEqual([]);
}
let token = "";

test("a service, a bundle and an agent, with nothing typed but names", async () => {
  const { boss, project, api } = bench;
  const page = await hirz.open({ as: boss, ...sharp });
  await page.goto(`/projects/${project}/agents`);
  // Nothing is there, so it begins with what agents may reach.
  await page.getByText("Agents can reach nothing yet").waitFor();
  await page.getByRole("button", { name: "Add a service" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Stripe" }).waitFor();
  await fine(page, "service-choose");
  await page.getByRole("dialog").getByRole("button", { name: "Any HTTP API" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("shop-api");
  await dialog.getByLabel("Addresses").fill(api.host);
  await dialog.getByRole("combobox", { name: "Kept in" }).click();
  await page.getByRole("option", { name: "Production" }).click();
  await dialog.getByRole("combobox", { name: "Token", exact: true }).click();
  await page.getByRole("option", { name: "SHOP_TOKEN" }).click();
  await dialog.getByRole("combobox", { name: "Ask a person first" }).click();
  await page.getByRole("option", { name: "Before something changes" }).click();
  await fine(page, "service-form");
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  const [service] = (await boss.call(agentServices.list, { project })).items;
  expect(service).toMatchObject({
    settings: { credential: { type: "bearer", value: { environment: "prod", path: "/", secret: "SHOP_TOKEN" } } },
    ask: { methods: ["POST", "PUT", "PATCH", "DELETE"], approvers: [] },
  });

  await page.getByRole("tab", { name: "Skills" }).click();
  await page.getByRole("button", { name: "New skill" }).click();
  await dialog.getByLabel("Name", { exact: true }).fill("refunds");
  await dialog.getByLabel("When it is useful").fill("A customer wants their money back");
  await dialog.getByLabel("What to do").fill("# Refunds\n\nLook at the order first.");
  await dialog.getByRole("button", { name: "Create" }).click();
  await dialog.waitFor({ state: "detached" });

  await page.getByRole("tab", { name: "Bundles" }).click();
  await page.getByRole("button", { name: "New bundle" }).click();
  await dialog.getByLabel("Name", { exact: true }).fill("support");
  await dialog.getByRole("checkbox", { name: "shop-api" }).click();
  await dialog.getByRole("checkbox", { name: "refunds" }).click();
  await fine(page, "bundle-form");
  await dialog.getByRole("button", { name: "Create" }).click();
  await dialog.waitFor({ state: "detached" });
  await fine(page, "bundles");

  await page.getByRole("button", { name: "Run", exact: true }).click();
  await dialog.getByText("hirz with support").waitFor();
  await dialog.getByRole("tab", { name: "In a container" }).click();
  await dialog.getByLabel("What it is for").fill("Answer ticket 4711");
  await dialog.getByRole("button", { name: "Get a token for it" }).click();
  token = (await dialog.locator("pre").first().innerText()).split("=")[1]!.trim();
  expect(token).toMatch(/^hzn_/);
  await fine(page, "run-container");
  await page.context().close();
}, 120_000);

test("a request is approved on a phone, exactly as it is sent, and the agent goes on", async () => {
  const { boss, curl, url, api, key } = bench;
  expect((await curl(token, `${url}/v1/orders/4711`)).status).toBe(200);
  const waiting = curl(
    token,
    `${url}/v1/refunds`,
    "-H",
    "content-type: application/json",
    "-d",
    '{"order":4711,"amount":2500}',
  );
  const page = await hirz.open({
    as: boss,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    ...sharp,
  });
  // The notice in the bell leads to it.
  await page.goto("/agents");
  await until(async () => (await boss.call(contract.notices.list, {})).items.length);
  await page.reload();
  await page.getByRole("button", { name: /^Notices, / }).click();
  await page.getByRole("link", { name: /needs your approval: POST/ }).click();
  await page.getByRole("heading", { name: "support needs your approval" }).waitFor();
  await page.getByText('{"order":4711,"amount":2500}').waitFor();
  await page.getByText("Answer ticket 4711").waitFor();
  expect(await page.content()).not.toContain(key);
  await fine(page, "approve-phone");
  expect(api.seen.some(({ method }) => method === "POST")).toBe(false);
  await page.getByRole("button", { name: "Approve" }).click();
  await page.getByText("Boss approved it.").waitFor();
  expect((await waiting).status).toBe(200);
  expect(api.seen.at(-1)).toMatchObject({ method: "POST", body: '{"order":4711,"amount":2500}' });

  // Another one is refused, with a word for the agent.
  const other = curl(token, `${url}/v1/refunds`, "-X", "DELETE");
  await page.goto("/agents?view=asks");
  await page.getByRole("link", { name: /^DELETE/ }).click();
  await page.getByLabel("A word for the agent").fill("Never delete refunds");
  await page.getByRole("button", { name: "Refuse" }).click();
  await page.getByText("Boss refused it.").waitFor();
  const answer = await other;
  expect(answer.status).toBe(403);
  expect(answer.body).toContain("Never delete refunds");
  await page.context().close();
}, 120_000);

test("people see what an agent did, and stop it, or all of them", async () => {
  const { boss, curl, url } = bench;
  await curl(token, "https://elsewhere.shop.test/");
  const more = await bench.start("support", { name: "Night shift" });
  const page = await hirz.open({ as: boss, ...sharp });
  await page.goto("/agents");
  await page.getByText(/^\d refused$/).waitFor();
  await fine(page, "sessions");
  await page.getByRole("button", { name: "support", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("/v1/orders/4711").waitFor();
  await dialog.getByText("No service of its bundle covers it").waitFor();
  await fine(page, "session-requests");
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Stop support" }).click();
  await dialog.getByRole("button", { name: "Stop", exact: true }).click();
  await until(async () => (await curl(token, `${url}/v1/orders`)).error.includes("407"), 4);
  await page.getByRole("button", { name: "Stop all" }).click();
  await dialog.getByRole("button", { name: "Stop all" }).click();
  await page.getByText("No agent is at work").waitFor();
  expect((await boss.call(agentSessions.get, { session: more.id })).state).toBe("stopped");
  await page.context().close();
}, 120_000);

test("a change to a bundle in use says how many agents have it now, and a proxy of one's own is added", async () => {
  const { boss, project } = bench;
  await bench.start("support");
  const page = await hirz.open({ as: boss, language: "ar", ...sharp });
  await page.goto(`/projects/${project}/agents?view=bundles`);
  await page
    .getByRole("button", { name: "المزيد من الخيارات لـ support" })
    .or(page.getByRole("button", { name: /support/ }))
    .first()
    .click();
  await page.getByRole("menuitem", { name: "تعديل" }).click();
  await page.getByText("يعمل بها وكيل واحد الآن").waitFor();
  await page.getByRole("switch").click();
  await fine(page, "bundle-running-ar");
  await page.getByRole("button", { name: "حفظ" }).click();
  await page.getByText("وصل التغيير إلى وكيل واحد يعمل الآن").waitFor();
  expect((await boss.call(bundles.list, { project })).items[0]!.elsewhere).toBe("open");

  await page.goto("/agents?view=proxies");
  await page.getByRole("button", { name: "وسيط جديد" }).click();
  await page.getByRole("dialog").getByRole("textbox").fill("المكتب الخلفي");
  await page.getByRole("dialog").getByRole("button", { name: "إنشاء" }).click();
  await page.getByText("HIRZ_PROXY_TOKEN=hzx_").waitFor();
  await fine(page, "proxy-start-ar");
  await page.context().close();
}, 120_000);
