import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { contract } from "@hirz/contracts";
import { accounts, invoices } from "@hirz/db";
import { eq, sql } from "drizzle-orm";
import type { Page } from "playwright-core";
import { billingDue, collect } from "../../apps/api/src/modules/billing/engine";
import { accessibilityProblems, sidewaysScroll, type TestBrowser, testBrowser } from "../support/browser";
import { secure } from "../support/second-factor";
import { type Client, owner } from "../support/server";
import { stripeStandIn } from "../support/services/stripe";

const bank = stripeStandIn();
let hirz: TestBrowser;
let runs: Client;
const pictures = process.env.PICTURES;
const sharp = pictures ? { deviceScaleFactor: 2 } : {};
beforeAll(async () => {
  hirz = await testBrowser({ STRIPE_SECRET_KEY: bank.key, HIRZ_CONTACT: "sales@example.com" });
  Object.assign(hirz.road.routes, bank.routes);
  runs = await owner(hirz, "Lina");
  await secure(runs);
}, 60_000);
afterAll(() => hirz.stop());

async function fine(page: Page, name: string) {
  await page.waitForTimeout(250);
  if (pictures) {
    mkdirSync(pictures, { recursive: true });
    await page.screenshot({ path: `${pictures}/${name}.png`, fullPage: true });
  }
  expect([name, await accessibilityProblems(page)]).toEqual([name, []]);
  expect(await sidewaysScroll(page)).toBe(0);
}
/** The page of Stripe, where the person types the card. */
const stripePage = (page: Page, card: Parameters<typeof bank.enter>[1] = {}) =>
  page.route("https://checkout.stripe.com/**", (route) => {
    const { back } = bank.enter(route.request().url(), card);
    return route.fulfill({
      contentType: "text/html",
      body: `<a href="${back.replaceAll("&", "&amp;")}">Save card</a>`,
    });
  });

test("from the free plan to a paid one: a card at Stripe, one payment, a receipt, and back down", async () => {
  const boss = await owner(hirz, "Omar");
  const org = (await boss.call(contract.organizations.session)).organization!.id;
  await boss.call(contract.projects.create, { body: { name: "Shop" } });
  const page = await hirz.open({ as: boss, ...sharp });
  await stripePage(page);
  await page.goto("/settings");
  await page.getByRole("tab", { name: "Plan" }).click();
  await page.getByText("1 of 5").first().waitFor();
  await fine(page, "plan-free");
  await page.getByRole("button", { name: "Choose Team" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("You pay $25 a month").waitFor();
  await fine(page, "plan-choose");
  await dialog.getByRole("button", { name: "Enter a card" }).click();
  // The plan was read before the card was saved, and the answer is slow. It must not win.
  await page.route(
    "**/v1/billing",
    async (route) => {
      const saved = page.waitForResponse("**/v1/billing/card/done");
      const early = await route.fetch();
      await saved;
      await page.waitForTimeout(300);
      await route.fulfill({ response: early }).catch(() => {});
    },
    { times: 1 },
  );
  await page.getByRole("link", { name: "Save card" }).click();
  // Back here, what was chosen before is still chosen, also when the page is loaded once more.
  await dialog.getByRole("button", { name: "Choose Team" }).waitFor();
  await page.waitForURL((url) => !url.search.includes("card="));
  await page.reload();
  await dialog.getByRole("button", { name: "Choose Team" }).click();
  await page.getByText("Paid until").waitFor();
  await page.getByText("Team, first month").waitFor();
  await page.getByText("visa ending in 4242, until 11/2030").waitFor();
  expect(page.url()).not.toContain("card=");
  expect(bank.taken.map((one) => one.cents)).toEqual([2500]);

  await page.getByRole("button", { name: "Choose Free" }).click();
  await dialog.getByText("What you paid for stays until").waitFor();
  await dialog.getByRole("button", { name: "Choose Free" }).click();
  await page.getByText("you go to the plan Free").waitFor();
  const days = Array.from(
    { length: 29 },
    (_, i) => sql`(${org}, (now() at time zone 'utc')::date - ${i + 1}::int, ${900 + ((i * 7919) % 2600)}::int)`,
  );
  await hirz.services.system.execute(
    sql`insert into usage_days (org_id, day, requests) values ${sql.join(days, sql`, `)}`,
  );
  await page.reload();
  await page.getByText("Requests each day").first().waitFor();
  await fine(page, "plan-paid");
  await page.getByRole("button", { name: "Keep Team" }).click();
  await dialog.getByRole("button", { name: "Keep Team" }).click();
  await page.getByText("you go to the plan Free").waitFor({ state: "detached" });

  const arabic = await hirz.open({ as: boss, language: "ar", theme: "dark", ...sharp });
  await arabic.goto("/settings?view=plan");
  await arabic.getByText("خطتك").waitFor();
  await fine(arabic, "plan-ar");
}, 60_000);

test("a renewal that did not work is said on the page, and another card repairs it", async () => {
  const boss = await owner(hirz, "Salma");
  const org = (await boss.call(contract.organizations.session)).organization!.id;
  const { url } = await boss.call(contract.billing.card);
  await boss.call(contract.billing.saveCard, { body: { session: bank.enter(url, { works: false }).session } });
  const { system } = hirz.services;
  const long = sql`now() - interval '1 month 1 minute'`;
  await system
    .update(accounts)
    .set({ plan: "team", startedAt: long, periodEnd: sql`now() - interval '1 minute'` } as never)
    .where(eq(accounts.orgId, org));
  await billingDue(hirz.services);
  const [invoice] = await system.select().from(invoices).where(eq(invoices.orgId, org));
  await collect(hirz.services, { id: invoice!.id });
  const page = await hirz.open({ as: boss, ...sharp });
  await stripePage(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Notices, 1 new" }).click();
  await page.getByText("The payment for Salma Ltd did not work").click();
  await page.getByText("The payment of $25 did not work").waitFor();
  await fine(page, "plan-failed");
  await page.getByRole("alert").getByRole("button", { name: "Enter another card" }).click();
  await page.getByRole("link", { name: "Save card" }).click();
  await page.getByText("The payment of $25 did not work").waitFor({ state: "detached" });
  await page.getByText("Paid", { exact: true }).waitFor();
}, 60_000);

test("whoever runs the server agrees on a plan with one organisation, and a full plan says so", async () => {
  const boss = await owner(hirz, "Nour");
  const page = await hirz.open({ as: runs, ...sharp });
  await page.goto("/server/organizations");
  await page.getByRole("button", { name: "More for Nour Ltd" }).click();
  await page.getByRole("menuitem", { name: "Agree on a plan" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Projects", { exact: true }).fill("0");
  await fine(page, "server-plan");
  await dialog.getByRole("button", { name: "Save" }).click();
  await dialog.waitFor({ state: "detached" });
  const theirs = await hirz.open({ as: boss, ...sharp });
  await theirs.goto("/");
  await theirs.getByRole("button", { name: "New project" }).first().click();
  await theirs.getByLabel("Name", { exact: true }).fill("Shop");
  await theirs.getByRole("dialog").getByRole("button", { name: "Create", exact: false }).click();
  await theirs
    .getByText("no more room", { exact: false })
    .or(theirs.getByText("plan", { exact: false }))
    .first()
    .waitFor();
}, 60_000);

test("where addresses are confirmed, signing up says to look in the mail, and the link opens the door", async () => {
  const strict = await testBrowser({ HIRZ_CONFIRM_EMAIL: "true", SMTP_URL: "smtp://localhost:1" });
  try {
    const page = await strict.open(sharp);
    await page.goto("/sign-up");
    await page.getByLabel("Name").fill("Huda");
    await page.getByLabel("Email").fill("huda@example.com");
    await page.getByLabel("Password").fill("correct horse battery");
    await page
      .getByRole("button", { name: "Create" })
      .or(page.getByRole("button", { name: "Sign up" }))
      .first()
      .click();
    await page.getByRole("heading", { name: "Look in your mail" }).waitFor();
    await fine(page, "confirm");
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill("huda@example.com");
    await page.getByLabel("Password", { exact: true }).fill("correct horse battery");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByText("Your address is not confirmed yet").waitFor();
    await page.goto(/http\S+/.exec(strict.mails.at(-1)!.text)![0]);
    await page.waitForURL("**/welcome");
  } finally {
    await strict.stop();
  }
}, 60_000);
