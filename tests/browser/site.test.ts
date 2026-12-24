import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { $ } from "bun";
import { type Browser, chromium } from "playwright-core";
import { command, links } from "../../apps/site/lib/links";
import { home, type Locale, messages } from "../../apps/site/lib/messages";
import { accessibilityProblems, sidewaysScroll } from "../support/browser";

const root = `${import.meta.dir}/../..`;
const locales: Locale[] = ["en", "ar"];
let browser: Browser;
let site: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
  await $`bun run build`.cwd(`${root}/apps/site`).quiet();
  site = Bun.serve({
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      const file = decodeURIComponent(pathname.endsWith("/") ? `${pathname}index.html` : pathname);
      return new Response(Bun.file(`${root}/apps/site/out${file}`));
    },
  });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
}, 300_000);
afterAll(async () => {
  await browser?.close();
  await site?.stop(true);
});

const open = async (locale: Locale, options: Parameters<Browser["newPage"]>[0] = {}) => {
  const page = await browser.newPage(options);
  await page.goto(new URL(home[locale], site.url).href);
  return page;
};
const progress = (selector: string) =>
  `Number(getComputedStyle(document.querySelector("${selector}")).getPropertyValue("--p"))`;

test("both languages say the same things, and every guide they point at exists", () => {
  const shape = (value: unknown): unknown =>
    value && typeof value === "object"
      ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, shape(inner)]))
      : typeof value;
  expect(shape(messages.ar)).toEqual(shape(messages.en));
  const files = Object.values(links).flatMap((link) => link.split("/blob/main/")[1] ?? []);
  expect(files.length).toBeGreaterThan(15);
  expect(files.filter((file) => !existsSync(`${root}/${file}`))).toEqual([]);
});

test("reads well in both languages, on every screen of the drawn dashboard, on a phone and on a wide screen", async () => {
  for (const locale of locales)
    for (const width of [360, 720, 1440]) {
      const page = await open(locale, { reducedMotion: "reduce", viewport: { width, height: 800 } });
      expect(await page.getAttribute("html", "dir")).toBe(locale === "ar" ? "rtl" : "ltr");
      const { nav } = messages[locale].product;
      for (const [screen, name] of Object.entries(nav)) {
        await page.locator(".frame nav").getByRole("button", { name, exact: true }).click();
        const where = `${locale} ${width} ${screen}`;
        expect([where, await accessibilityProblems(page)]).toEqual([where, []]);
        expect([where, await sidewaysScroll(page)]).toEqual([where, 0]);
      }
      await page.close();
    }
}, 120_000);

test("scrolling closes the keys around the value, and less motion shows them closed", async () => {
  const page = await open("en", { viewport: { width: 1280, height: 800 } });
  await page.waitForFunction(`${progress(".sealed")} === 0`);
  await page.evaluate(`document.querySelector(".agents").scrollIntoView({ behavior: "instant" })`);
  await page.waitForFunction(`${progress(".sealed")} === 1`);
  await page.close();

  const calm = await open("en", { reducedMotion: "reduce" });
  expect(await calm.evaluate(progress(".sealed"))).toBe(1);
  await calm.close();
});

test("the drawn dashboard answers", async () => {
  const t = messages.en.product;
  const page = await open("en");
  const frame = page.locator(".frame");
  const press = (name: string) => frame.getByRole("button", { name, exact: true }).click();
  await press(`${t.secrets.missing}, ${t.secrets.fill}: CHECKOUT_V2`);
  await press(`${t.secrets.missing}, ${t.secrets.fill}: SESSION_SECRET`);
  await frame.getByText(t.secrets.none).waitFor();
  await frame.getByRole("textbox").fill("mail");
  expect(await frame.locator(".matrix tbody tr").count()).toBe(1);

  await press(t.nav.requests);
  await press(t.requests.hide);
  expect(await frame.getByText("api-v2").count()).toBe(0);
  await press(t.requests.approve);
  await frame.getByText(t.requests.done).waitFor();

  await page.getByRole("button", { name: t.screens.accounts.title }).click();
  await press(t.accounts.run);
  await frame.getByRole("cell", { name: "Rana Khalil" }).waitFor();

  await press(t.nav.insights);
  await frame.getByRole("slider").fill("0");
  await frame.getByText(`${t.insights.day} 1: 58`).waitFor();

  await press(t.nav.syncs);
  await press(t.syncs.look);
  await press(t.syncs.send);
  await frame.getByText(t.syncs.changes).waitFor({ state: "detached" });

  await press(t.nav.rotations);
  await press(t.rotations.now);
  await frame.getByText(t.rotations.done).waitFor();

  await press(t.nav.agents);
  await press(t.agents.refuse);
  await frame.getByText(t.agents.refused).waitFor();
  await press(t.agents.again);
  await press(t.agents.stop);
  await frame.getByText(t.agents.stopped).waitFor();

  await press(t.nav.certificates);
  await press(`${t.certificates.renew}: db.harbor.internal`);
  await frame.getByText(t.certificates.renewed, { exact: true }).waitFor();

  await press(t.nav.audit);
  const events = frame.locator(".events li");
  expect(await events.first().innerText()).toContain("renewed db.harbor.internal");
  await frame.getByRole("radio", { name: t.audit.machines }).check();
  expect(await events.count()).toBe(2);
  await page.close();
});

test("copies the command, and changes the language", async () => {
  const page = await open("en", { permissions: ["clipboard-read", "clipboard-write"] });
  await page.getByRole("button", { name: messages.en.start.copy }).click();
  await page.getByRole("button", { name: messages.en.start.copied }).waitFor();
  expect(await page.evaluate("navigator.clipboard.readText()")).toBe(command);
  await page.getByRole("navigation").getByRole("link", { name: messages.en.nav.language }).click();
  await page.getByRole("heading", { level: 1, name: messages.ar.hero.title }).waitFor();
  await page.close();
});
