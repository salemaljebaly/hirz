import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { contract } from "@hirz/contracts";
import type { Page } from "playwright-core";
import {
  accessibilityProblems,
  formProblems,
  sidewaysScroll,
  type TestBrowser,
  testBrowser,
  windows,
} from "../support/browser";
import { join, owner } from "../support/server";

let hirz: TestBrowser;
const pictures = process.env.PICTURES;
beforeAll(async () => {
  hirz = await testBrowser();
  if (pictures) mkdirSync(pictures, { recursive: true });
}, 240_000);
afterAll(() => hirz.stop());
const noProblems = () => expect(hirz.problems.splice(0)).toEqual([]);
const tour = (page: Page) => page.getByRole("dialog", { name: "A tour of Hirz" });
const step = (page: Page, title: string) => tour(page).getByRole("heading", { name: title }).waitFor();
/** Long enough for a window that would open by itself. */
const staysClosed = async (page: Page) => {
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.waitForLoadState("networkidle");
  expect(await page.locator(windows).count()).toBe(0);
};

test("it opens once for a new person, on no other page than the first, and never again on any device", async () => {
  const me = await owner(hirz, "Lina");
  const page = await hirz.open({ as: me, isNew: true });
  await page.goto("/audit");
  await staysClosed(page);
  await page.goto("/");
  await step(page, "Welcome to Hirz");
  // Not taken to the end, so it is there again after a reload.
  await page.getByRole("button", { name: "Start the tour" }).click();
  await step(page, "All environments side by side");
  await page.reload();
  await step(page, "Welcome to Hirz");
  const saved = page.waitForResponse((answer) => answer.url().endsWith("/update-user") && answer.ok());
  await page.getByRole("button", { name: "Not now" }).click();
  await saved;
  await tour(page).waitFor({ state: "detached" });
  await page.getByRole("link", { name: "Audit log" }).click();
  await page.waitForURL("**/audit");
  await page.getByRole("link", { name: "Projects" }).click();
  await staysClosed(page);
  const elsewhere = await hirz.open({ as: me, isNew: true });
  await elsewhere.goto("/");
  await staysClosed(elsewhere);
  noProblems();
  await page.context().close();
  await elsewhere.context().close();
}, 60_000);

test("the first window leads straight to the first project", async () => {
  const me = await owner(hirz, "Omar");
  const page = await hirz.open({ as: me, isNew: true });
  await page.goto("/");
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByRole("dialog", { name: "New project" }).getByLabel("Name").fill("Booking");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.waitForURL("**/projects/booking");
  await page.goto("/");
  await staysClosed(page);
  noProblems();
  await page.context().close();
}, 60_000);

test("it runs again from the menu, from the keyboard and on a phone, and leads to the pages it shows", async () => {
  const me = await owner(hirz, "Salma");
  await me.call(contract.projects.create, { body: { name: "Shop" } });
  const page = await hirz.open({ as: me });
  await page.goto("/projects/shop");
  await page.getByRole("button", { name: "Salma", exact: true }).click();
  await page.getByRole("menuitem", { name: "A tour of Hirz" }).click();
  await step(page, "Welcome to Hirz");
  // Somebody with a project is not asked to make their first one.
  expect(await tour(page).getByRole("button", { name: "New project" }).count()).toBe(0);
  await page.getByRole("button", { name: "Start the tour" }).click();
  await page.keyboard.press("ArrowRight");
  await step(page, "Your app gets them when it starts");
  await page.keyboard.press("ArrowLeft");
  await step(page, "All environments side by side");
  await page.getByRole("button", { name: /^Step 4:/ }).click();
  await step(page, "Passwords that change by themselves");
  // The places in the menu are measured after the step is drawn, so they come a moment later than its title.
  await page.locator("[data-lifted]").nth(1).waitFor();
  expect(await page.locator("[data-lifted]").allInnerTexts()).toEqual(["Rotations", "Dynamic secrets"]);
  await tour(page).getByRole("button", { name: "Rotations" }).click();
  await page.waitForURL("**/projects/shop/rotations");
  await staysClosed(page);
  await page.keyboard.press("Control+K");
  await page.getByRole("combobox").fill("tour");
  await page.keyboard.press("Enter");
  await step(page, "Welcome to Hirz");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 375, height: 800 });
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("button", { name: "Salma", exact: true }).click();
  await page.getByRole("menuitem", { name: "A tour of Hirz" }).click();
  await step(page, "Welcome to Hirz");
  await page.waitForFunction((windows) => document.querySelectorAll(windows).length === 1, windows);
  noProblems();
  await page.context().close();
}, 60_000);

test("a member sees only what they may do, and whoever looks through their eyes does not take their tour", async () => {
  const boss = await owner(hirz, "Boss");
  const member = await join(hirz, boss, "Nour");
  const { items } = await boss.call(contract.organizations.members, {});
  const { id } = items.find(({ name }) => name === "Nour")!;
  await boss.call(contract.organizations.assumeMember, { member: id, body: { reason: "Helping them" } });
  expect((await boss.call(contract.organizations.session)).toured).toBe(true);
  await boss.call(contract.organizations.stopAssuming);
  expect((await boss.call(contract.organizations.session)).toured).toBe(false);
  const page = await hirz.open({ as: member, isNew: true });
  await page.goto("/");
  await step(page, "Welcome to Hirz");
  await page.getByRole("button", { name: "Start the tour" }).click();
  await page.getByRole("button", { name: /^Step 9:/ }).click();
  await step(page, "Where do you want to begin?");
  await tour(page).getByRole("button", { name: "Make a project" }).waitFor();
  expect(await tour(page).getByRole("button", { name: "Invite your team" }).count()).toBe(0);
  await tour(page).getByRole("button", { name: "Show advanced options" }).click();
  await tour(page).getByRole("button", { name: "Hide advanced options" }).waitFor();
  await tour(page).getByRole("button", { name: "Done" }).click();
  await staysClosed(page);
  noProblems();
  await page.context().close();
}, 60_000);

for (const look of [
  { language: "en", theme: "light", next: "Next", start: "Start the tour" },
  { language: "ar", theme: "dark", next: "التالي", start: "ابدأ الجولة" },
] as const)
  test(`every step is in order, on a phone too: ${look.language}, ${look.theme}`, async () => {
    const me = await owner(hirz, "Huda");
    await me.call(contract.projects.create, { body: { name: "Shop" } });
    const { next, start, ...rest } = look;
    const found: Record<string, unknown> = {};
    const walk = async (size: string, viewport: { width: number; height: number }) => {
      const page = await hirz.open({ as: me, ...rest, viewport, ...(pictures && { deviceScaleFactor: 2 }) });
      await page.goto("/projects/shop");
      await page.getByRole("heading", { level: 1 }).waitFor();
      await page.waitForLoadState("networkidle");
      await page.evaluate(() => dispatchEvent(new Event("hirz-tour")));
      const dialog = page.locator(windows);
      let button = 0;
      for (let i = 0; i < 10; i++) {
        await dialog.getByRole("heading", { level: 2 }).nth(1).waitFor();
        const problems = [...(await formProblems(page)), ...(await accessibilityProblems(page))];
        const cut = await page.evaluate(() => {
          const scene = document.querySelector("[data-scene]");
          const edge = scene?.getBoundingClientRect();
          return [...(scene?.querySelectorAll("*") ?? [])]
            .map((e) => ({ e, box: e.getBoundingClientRect() }))
            .filter(({ box }) => box.left < edge!.left || box.right > edge!.right || box.bottom > edge!.bottom)
            .map(({ e }) => `cut off in the picture: ${e.textContent}`);
        });
        problems.push(...cut);
        // Whoever presses “Next” again and again does not have to follow the button.
        const forward = dialog.getByRole("button", { name: i ? next : start, exact: true });
        if (i < 9) {
          const top = (await forward.boundingBox())!.y;
          if (i > 1 && Math.abs(top - button) > 1) problems.push(`the button moved from ${button} to ${top}`);
          button = top;
        }
        const sideways = await sidewaysScroll(page);
        if (sideways) problems.push(`scrolls sideways by ${sideways}`);
        if (problems.length) found[`${size} ${i}`] = problems;
        if (pictures) await page.screenshot({ path: `${pictures}/${look.language}-${look.theme}-${size}-${i}.png` });
        if (i < 9) await forward.click();
      }
      await page.context().close();
    };
    await Promise.all([walk("wide", { width: 1280, height: 800 }), walk("phone", { width: 375, height: 740 })]);
    expect(found).toEqual({});
    noProblems();
  }, 90_000);
