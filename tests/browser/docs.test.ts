import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import type { Page } from "playwright-core";
import { hrefOf, inOrder } from "../../apps/web/lib/docs/pages";
import { accessibilityProblems, sidewaysScroll, type TestBrowser, testBrowser } from "../support/browser";
import { owner } from "../support/server";

let hirz: TestBrowser;
const pictures = process.env.PICTURES;
const sharp = pictures ? { deviceScaleFactor: 2 } : {};
beforeAll(async () => {
  hirz = await testBrowser();
}, 300_000);
afterAll(() => hirz?.stop());

async function fine(page: Page, name: string) {
  await page.waitForTimeout(250);
  if (pictures) {
    mkdirSync(pictures, { recursive: true });
    await page.screenshot({ path: `${pictures}/${name}.png` });
  }
  expect([name, await accessibilityProblems(page)]).toEqual([name, []]);
  expect([name, await sidewaysScroll(page)]).toEqual([name, 0]);
}

test("every link leads somewhere, down to the heading, and every page is plain text too", async () => {
  const pages = new Map<string, string>();
  const waiting = inOrder.map(hrefOf);
  const wanted = new Map<string, string>();
  while (waiting.length) {
    const path = waiting.pop()!;
    if (pages.has(path)) continue;
    const answer = await fetch(hirz.webUrl + path);
    expect([path, answer.status]).toEqual([path, 200]);
    const html = await answer.text();
    pages.set(path, html);
    for (const [, href] of html.matchAll(/<a [^>]*?href="([^"]+)"/g)) {
      const { origin, pathname, hash } = new URL(href!.replaceAll("&amp;", "&"), hirz.webUrl + path);
      if (origin !== hirz.webUrl || !/^\/docs(\/|$)/.test(pathname)) continue;
      if (hash) wanted.set(pathname + hash, path);
      if (!pathname.endsWith(".md")) waiting.push(pathname);
    }
  }
  expect(pages.size).toBeGreaterThan(inOrder.length + 20);
  const missing = [...wanted].filter(([to]) => {
    const [path, id] = to.split("#");
    return !pages.get(path!)?.includes(` id="${decodeURIComponent(id!)}"`);
  });
  expect(missing).toEqual([]);

  const index = await fetch(`${hirz.webUrl}/llms.txt`).then((answer) => answer.text());
  const texts = [...index.matchAll(/\]\((\S+?\.md)\)/g)].map(([, to]) => new URL(to!, hirz.webUrl).pathname);
  expect(texts.length).toBeGreaterThanOrEqual(inOrder.length);
  for (const path of texts) {
    const answer = await fetch(hirz.webUrl + path);
    expect([path, answer.status, answer.headers.get("content-type")]).toEqual([
      path,
      200,
      "text/markdown; charset=utf-8",
    ]);
    expect(await answer.text()).toStartWith("# ");
  }
  for (const path of [
    "/docs/nothing-here",
    "/docs/api/nothing-here",
    "/docs/nothing-here.md",
    "/docs/..%2f..%2fREADME.md",
  ])
    expect([path, (await fetch(hirz.webUrl + path)).status]).toEqual([path, 404]);
}, 120_000);

test("somebody who is not signed in finds the documentation, searches it and copies a sample", async () => {
  const page = await hirz.open(sharp);
  await page.goto("/sign-in");
  await page.getByRole("link", { name: "Documentation" }).click();
  await page.waitForURL("**/docs");
  await fine(page, "docs-start");
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox").fill("root key");
  await page.getByRole("option", { name: "The root key" }).first().waitFor();
  await fine(page, "docs-search");
  await page.getByRole("option", { name: "The root key" }).first().click();
  await page.waitForURL("**/docs/self-hosting#the-root-key");
  const sample = page.locator("pre").first();
  await sample.locator("xpath=..").getByRole("button").click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await sample.innerText());
  await page.close();
}, 60_000);

const looks = [
  { name: "light", paths: ["/docs/secrets", "/docs/api/secrets"], open: {} },
  { name: "dark", paths: ["/docs/command-line", "/docs/deploy/server"], open: { theme: "dark" } },
  { name: "arabic", paths: ["/docs/agents", "/docs/api"], open: { language: "ar" } },
  {
    name: "phone",
    paths: inOrder.map(hrefOf),
    open: { language: "ar", viewport: { width: 375, height: 800 } },
  },
] as const;
for (const { name, paths, open } of looks)
  test(`reads well: ${name}`, async () => {
    const page = await hirz.open({ ...sharp, ...open });
    for (const path of paths) {
      await page.goto(path);
      await fine(page, `docs-${name}-${path.split("/").at(-1)}`);
    }
    if (name === "phone") {
      await page.locator("header button").first().click();
      await page.getByRole("dialog").getByRole("link").first().waitFor();
      await fine(page, "docs-phone-menu");
    }
    await page.close();
  }, 120_000);

test("the menu of a person leads there, and nothing went wrong on the way", async () => {
  const page = await hirz.open({ as: await owner(hirz, "Lina") });
  await page.goto("/");
  await page.getByRole("button", { name: "Lina", exact: true }).click();
  await page.getByRole("menuitem", { name: "Documentation" }).click();
  await page.waitForURL("**/docs");
  await page.getByRole("link", { name: "Dashboard" }).click();
  await page.waitForURL((url) => url.pathname === "/");
  await page.close();
  expect(hirz.problems).toEqual([]);
}, 60_000);
