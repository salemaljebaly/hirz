import { createServer } from "node:net";
import axe from "axe-core";
import { $ } from "bun";
import { type BrowserContextOptions, chromium, type Page } from "playwright-core";
import { type Client, testServer } from "./server";
import { Road } from "./syncs";

const root = `${import.meta.dir}/../..`;
const freePort = () =>
  new Promise<number>((done) => {
    const probe = createServer().listen(0, () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => done(port));
    });
  });

/** A test against an old build says nothing, so the build is made again when a file is newer. */
async function buildIfOld() {
  const built = Bun.file(`${root}/apps/web/.next/standalone/apps/web/server.js`);
  const since = (await built.exists()) ? built.lastModified : 0;
  const sources = [
    "apps/web/{app,components,lib,messages,public}/**",
    "apps/web/*.{ts,json}",
    "packages/{contracts,permissions,formats,config}/src/**",
    "docs/**/*.md",
  ];
  let seen = 0;
  for (const pattern of sources) {
    for await (const file of new Bun.Glob(pattern).scan({ cwd: root, onlyFiles: true })) {
      seen++;
      if (file.includes(".test.") || file.endsWith("next-env.d.ts")) continue;
      if (Bun.file(`${root}/${file}`).lastModified <= since) continue;
      const { exitCode, stderr, stdout } = await $`bun run build`.cwd(`${root}/apps/web`).quiet().nothrow();
      if (exitCode) throw new Error(`The dashboard does not build:\n${stdout}\n${stderr}`);
      return;
    }
  }
  if (seen < 50) throw new Error("The sources of the dashboard were not found.");
}

/** The dashboard as it is shipped, in front of a new server, with a real browser. */
export async function testBrowser(settings: Record<string, string> = {}) {
  await buildIfOld();
  const port = await freePort();
  const url = `http://localhost:${port}`;
  /** Services that the server talks to can be put on it, as in the tests of the syncs. */
  const road = new Road();
  const server = await testServer({ HIRZ_URL: url, ...settings }, { send: road.send });
  const web = Bun.spawn(["node", "server.js"], {
    cwd: `${root}/apps/web/.next/standalone/apps/web`,
    stdout: "ignore",
    stderr: "inherit",
    env: {
      PATH: process.env.PATH,
      PORT: String(port),
      HOSTNAME: "localhost",
      HIRZ_API_URL: server.url,
      NODE_ENV: "production",
    },
  });
  for (let i = 0; ; i++) {
    if (
      await fetch(`${url}/sign-in`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    if (i > 100) throw new Error("The dashboard did not start.");
    await Bun.sleep(100);
  }
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH ?? "/opt/pw-browsers/chromium",
  });
  const problems: string[] = [];
  const toured = new WeakSet<Client>();
  return {
    ...server,
    webUrl: url,
    browser,
    road,
    problems,
    /** A new window. With a client, it is signed in as that person, who has seen the tour unless they are new. */
    async open(
      options: BrowserContextOptions & {
        as?: Client;
        language?: "en" | "ar";
        theme?: "light" | "dark";
        advanced?: boolean;
        isNew?: boolean;
      } = {},
    ): Promise<Page> {
      const { as, language = "en", theme = "light", advanced = false, isNew = false, ...rest } = options;
      if (as && !isNew && !toured.has(as)) {
        const { ok } = await as.fetch("/api/auth/update-user", { method: "POST", body: { toured: true } });
        if (!ok) throw new Error("The tour could not be marked as seen.");
        toured.add(as);
      }
      const context = await browser.newContext({
        baseURL: url,
        locale: language,
        colorScheme: theme,
        viewport: { width: 1280, height: 800 },
        permissions: ["clipboard-read", "clipboard-write"],
        ...rest,
      });
      if (advanced) await context.addInitScript(() => localStorage.setItem("hirz-advanced", "yes"));
      if (as) await context.addCookies([...as.cookies].map(([name, value]) => ({ name, value, url })));
      const page = await context.newPage();
      if (process.env.WAIT) page.setDefaultTimeout(Number(process.env.WAIT));
      page.on("pageerror", (error) => problems.push(`${page.url()}: ${error.message}`));
      page.on("console", (message) => {
        // A refusal the page handles still prints a line in the console of the browser.
        if (message.type() === "error" && !/Failed to load resource/.test(message.text()))
          problems.push(`${page.url()}: ${message.text()}`);
      });
      return page;
    },
    async stop() {
      await browser.close();
      web.kill();
      await server.stop();
    },
  };
}
export type TestBrowser = Awaited<ReturnType<typeof testBrowser>>;

/** What axe finds and a person with a screen reader or weak sight would hit, and sentences with an empty blank. */
export async function accessibilityProblems(page: Page) {
  const blanks = await page.evaluate(() => {
    // A sample may say {NAME} itself.
    const samples = [...document.querySelectorAll("code, pre")].map((e) => e.textContent).join("\n");
    return [
      // biome-ignore lint/performance/useDomNodeTextContent: only what a person sees, not the scripts
      document.body.innerText,
      ...[...document.querySelectorAll("[aria-label]")].map((e) => e.getAttribute("aria-label")),
    ]
      .join("\n")
      .match(/\{[a-z]\w*\}/gi)
      ?.filter((blank) => !samples.includes(blank));
  });
  if (blanks?.length) return blanks.map((blank) => `not filled in: ${blank}`);
  await page.evaluate(axe.source);
  await settled(page);
  const { violations } = await page.evaluate(() =>
    (window as unknown as { axe: typeof axe }).axe.run(document, { resultTypes: ["violations"] }),
  );
  return violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map(
      (v) =>
        `${v.id}: ${v.nodes
          .slice(0, 3)
          .map((n) => n.html.slice(0, 160))
          .join(" | ")}`,
    );
}
export const sidewaysScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** A window over the page. The short notes in the corner have the same role, and a type. */
export const windows = "[role=dialog]:not([data-type]), [role=alertdialog]:not([data-type])";

/** Half faded out or half way in is not what anybody looks at. What turns for ever is not waited for. */
const settled = (page: Page) =>
  page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter((one) => Number.isFinite(one.effect?.getComputedTiming().endTime))
        .map((one) => one.finished),
    ),
  );

/** What is out of order in the form or the question that is open: seen by eye at once, and by no other test. */
export const formProblems = async (page: Page) => {
  await settled(page);
  return page.evaluate((windows) => {
    const open = [...document.querySelectorAll<HTMLElement>(windows)].at(-1);
    if (!open) return ["it is not open"];
    const found: string[] = [];
    const seen = (e: Element) => e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0;
    const nameOf = (e: Element) =>
      (e.closest(".field")?.querySelector("label")?.textContent || e.getAttribute("aria-label") || e.textContent || "?")
        .trim()
        .slice(0, 40);
    const fields = [...open.querySelectorAll(".field")].filter(seen).map((field) => {
      const control = field.querySelector("input:not([type=hidden], [aria-hidden=true]), textarea, [role=combobox]");
      return { field, top: (control ?? field).getBoundingClientRect().top, box: field.getBoundingClientRect() };
    });
    for (const [i, one] of fields.entries())
      for (const other of fields.slice(i + 1)) {
        if (one.field.contains(other.field) || one.field.parentElement !== other.field.parentElement) continue;
        const beside = one.box.right <= other.box.left + 1 || other.box.right <= one.box.left + 1;
        if (beside && one.box.top < other.box.bottom && other.box.top < one.box.bottom)
          if (Math.abs(one.top - other.top) > 1)
            found.push(`not on one line: ${nameOf(one.field)} | ${nameOf(other.field)}`);
      }
    const edge = open.getBoundingClientRect();
    for (const e of open.querySelectorAll("button, input, textarea, label, p, h2, [role=combobox]")) {
      if (!seen(e) || e.closest("pre, code, table, [aria-hidden=true], .sr-only")) continue;
      const box = e.getBoundingClientRect();
      if (box.width > 2 && (box.right > edge.right + 1 || box.left < edge.left - 1))
        found.push(`outside: ${nameOf(e)}`);
      if (e.tagName === "BUTTON" && e.scrollWidth > e.clientWidth + 1 && !e.querySelector(".truncate"))
        found.push(`cut off: ${nameOf(e)}`);
    }
    // Every window is the same one: at the end of the screen, as high as it, with the page shaded behind it.
    const end =
      document.dir === "rtl" || getComputedStyle(open).direction === "rtl" ? edge.left : innerWidth - edge.right;
    if (Math.abs(end) > 1 || edge.top > 1 || Math.abs(edge.height - innerHeight) > 1) found.push("not at the side");
    const shade = document.querySelectorAll(".overlay");
    if (shade.length < document.querySelectorAll(windows).length) found.push("no overlay behind it");
    if (document.activeElement?.matches("[data-close]")) found.push("one starts at the button that closes it");
    if (!open.contains(document.activeElement)) found.push("one starts outside of it");
    return [...new Set(found)];
  }, windows);
};
