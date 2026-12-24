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

for (const language of ["en", "ar"])
  test(`every link leads somewhere, down to the heading: ${language}`, async () => {
    const pages = new Map<string, string>();
    const waiting = inOrder.map(hrefOf);
    const wanted = new Map<string, string>();
    while (waiting.length) {
      const path = waiting.pop()!;
      if (pages.has(path)) continue;
      const answer = await fetch(hirz.webUrl + path, { headers: { cookie: `hirz-language=${language}` } });
      expect([path, answer.status]).toEqual([path, 200]);
      const html = await answer.text();
      pages.set(path, html);
      if (!path.endsWith(".md")) expect(html).toContain(`<html lang="${language}"`);
      for (const [, href] of html.matchAll(/<a [^>]*?href="([^"]+)"/g)) {
        const { origin, pathname, hash } = new URL(href!.replaceAll("&amp;", "&"), hirz.webUrl + path);
        if (origin !== hirz.webUrl || !/^\/docs(\/|$)/.test(pathname)) continue;
        if (hash) wanted.set(pathname + hash, path);
        waiting.push(pathname);
      }
    }
    expect(pages.size).toBeGreaterThan(inOrder.length + 20);
    const missing = [...wanted].filter(([to]) => {
      const [path, id] = to.split("#");
      return !pages.get(path!)?.includes(` id="${decodeURIComponent(id!)}"`);
    });
    expect(missing).toEqual([]);
  }, 120_000);

test("every page is plain text too, and an AI tool finds all of them", async () => {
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
  const everything = await fetch(`${hirz.webUrl}/llms-full.txt`).then((answer) => answer.text());
  expect(texts.filter((path) => !path.includes("/ar/") && !everything.includes(`<!-- ${path} -->`))).toEqual([]);
  expect((await fetch(`${hirz.webUrl}/llm.txt`)).url).toBe(`${hirz.webUrl}/llms.txt`);
  expect(await fetch(`${hirz.webUrl}/docs/ar/secrets.md`).then((answer) => answer.text())).toMatch(
    /^# .*[\u0621-\u064a]/,
  );
  for (const path of [
    "/docs/nothing-here",
    "/docs/api/nothing-here",
    "/docs/nothing-here.md",
    "/docs/ar/nothing-here.md",
    "/docs/search/xx",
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

test("a reader puts in their own server, and tries what the pages are about", async () => {
  const page = await hirz.open(sharp);
  // What is typed before the page is awake is lost.
  const go = (path: string) => page.goto(path, { waitUntil: "networkidle" });
  const pressed = (name: string) => page.getByRole("button", { name, exact: true }).click();
  await go("/docs");
  await page.getByRole("textbox", { name: "Address of your server" }).fill("vault.acme.dev");
  await page.getByRole("textbox", { name: "Project" }).fill("orders");
  await page.locator("pre", { hasText: "hirz login --server https://vault.acme.dev" }).first().waitFor();

  await go("/docs/self-hosting");
  await page.getByRole("button", { name: "Kubernetes" }).click();
  await page.getByRole("textbox", { name: "Your domain" }).fill("vault.acme.dev");
  await pressed("Traefik, as in k3s");
  const values = page.locator("pre", { hasText: "className: traefik" });
  expect(await values.innerText()).toContain("url: https://vault.acme.dev");
  expect(await values.innerText()).not.toContain("replicas");
  await page.getByRole("switch").click();
  await page.locator("pre", { hasText: "replicas: 1" }).waitFor();
  await fine(page, "docs-try-deploy");

  await go("/docs/agents");
  await pressed("pay money back");
  await pressed("Refuse");
  await page.getByText("The request ended at the proxy.").waitFor();
  expect(await page.getByText("demo-key").count()).toBe(0);
  await pressed("read the orders");
  await page.getByText("demo-key").waitFor();
  await page.getByText("The agent has its answer and never saw the key.").waitFor();
  await fine(page, "docs-try-agent");

  await go("/docs/concepts");
  await page.getByRole("switch", { name: "The root key" }).click();
  await page.getByText("They read everything.").waitFor();
  await fine(page, "docs-try-readers");

  await go("/docs/secrets");
  await page.getByRole("textbox", { name: "Stored in the folder" }).fill("A=1\nB=${A}2\nC=${NOWHERE}");
  await page.locator("dd", { hasText: /^12$/ }).waitFor();
  await page.locator("dd", { hasText: "NOWHERE" }).waitFor();
  await fine(page, "docs-try-references");
  await page.close();
}, 90_000);

test("one press changes the language, and the page is copied as text in it", async () => {
  const page = await hirz.open(sharp);
  await page.goto("/docs/secrets");
  await page.getByRole("button", { name: "العربية" }).click();
  await page.locator("html[lang=ar][dir=rtl]").waitFor();
  await page.getByRole("heading", { level: 1, name: "العمل مع الأسرار" }).waitFor();
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox").fill("المفتاح الجذر");
  await page.getByRole("option", { name: "المفتاح الجذر" }).first().waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "نسخ لأداة ذكاء اصطناعي" }).click();
  await page.waitForFunction(async () => /^# .*[ء-ي]/.test(await navigator.clipboard.readText()));
  await page.goto("/docs/commands");
  await page.getByText("هذه الصفحة بالإنجليزية فقط.").waitFor();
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
