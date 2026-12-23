import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { contract } from "@hirz/contracts";
import { $ } from "bun";
import type { Page } from "playwright-core";
import { accessibilityProblems, sidewaysScroll, type TestBrowser, testBrowser } from "../support/browser";
import { join, owner } from "../support/server";

let hirz: TestBrowser;
let me: Awaited<ReturnType<typeof owner>>;
const { keys } = contract;
const at = { project: "shop" };
const pictures = process.env.PICTURES;
const sharp = pictures ? { deviceScaleFactor: 2 } : {};
beforeAll(async () => {
  hirz = await testBrowser();
  me = await owner(hirz, "Lina");
  await me.call(contract.projects.create, { body: { name: "Shop" } });
}, 240_000);
afterAll(() => hirz.stop());

async function fine(page: Page, name: string) {
  await page.waitForTimeout(250);
  if (pictures) {
    mkdirSync(pictures, { recursive: true });
    await page.screenshot({ path: `${pictures}/${name}.png` });
  }
  expect([name, await accessibilityProblems(page), await sidewaysScroll(page)]).toEqual([name, [], 0]);
  expect(hirz.problems.splice(0)).toEqual([]);
}
const menu = async (page: Page, key: string, entry: string) => {
  await page.getByRole("button", { name: `More for ${key}` }).click();
  await page.getByRole("menuitem", { name: entry }).click();
};

test("a key is made with a name alone, tried, rotated, and what was encrypted before still opens", async () => {
  const page = await hirz.open({ as: me, ...sharp });
  await page.goto("/projects/shop/keys");
  await page.getByText("Encrypt without keeping a key").waitFor();
  await fine(page, "keys-empty");
  await page.getByRole("button", { name: "New key" }).click();
  await page.getByLabel("Name").fill("cards");
  await fine(page, "keys-new");
  await page.getByRole("button", { name: "Make the key" }).click();
  await page.getByText("AES-256-GCM").waitFor();

  await page.getByRole("button", { name: "Try it" }).click();
  await page.getByLabel("Text", { exact: true }).fill("card 4242 مرحبا");
  await page.getByLabel(/Belongs to/).fill("order 7");
  await page.getByRole("button", { name: "Encrypt", exact: true }).click();
  const sealed = await page.getByText(/^hirz:1:/).innerText();
  await fine(page, "keys-try");
  await page.keyboard.press("Escape");

  await menu(page, "cards", "New version now");
  await page.getByRole("button", { name: "New version now" }).click();
  await page.getByText("Encrypting · Version 2").waitFor();

  await page.getByRole("button", { name: "Try it" }).click();
  await page.getByRole("tab", { name: "Decrypt" }).click();
  await page.getByLabel("Encrypted text").fill(sealed);
  await page.getByRole("button", { name: "Decrypt", exact: true }).click();
  await page.getByText("This does not open").waitFor();
  await page.getByLabel(/Belongs to/).fill("order 7");
  await page.getByRole("button", { name: "Decrypt", exact: true }).click();
  await page.getByText("card 4242 مرحبا").waitFor();
  await page.keyboard.press("Escape");

  await menu(page, "cards", "Versions");
  await page.getByText("Newest").waitFor();
  await fine(page, "keys-versions");
  await page.getByRole("button", { name: "Turn off" }).click();
  await page.getByRole("button", { name: "Turn on" }).waitFor();
  const { versions } = await me.call(keys.get, { ...at, key: "cards" });
  expect(versions.map(({ version, state }) => [version, state])).toEqual([
    [2, "on"],
    [1, "off"],
  ]);
  await page.context().close();
}, 60_000);

test("a key of one's own is brought along, may leave, and then may not any more", async () => {
  const pem = await $`openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256`.quiet().text();
  const page = await hirz.open({ as: me, ...sharp });
  await page.goto("/projects/shop/keys");
  await page.getByRole("button", { name: "New key" }).click();
  await page.getByRole("combobox", { name: "What is it for?" }).click();
  await page.getByRole("option", { name: "Signing" }).click();
  await page.getByLabel("Name").fill("releases");
  await page.getByRole("button", { name: /More options/ }).click();
  await page.getByRole("combobox", { name: "Algorithm" }).click();
  await page.getByRole("option", { name: "ECDSA P-384" }).click();
  await page.getByRole("switch", { name: "I have a key already" }).click();
  await page.getByLabel("The key", { exact: true }).fill(pem);
  await page.getByRole("switch", { name: "May leave this server" }).click();
  await fine(page, "keys-import");
  await page.getByRole("button", { name: "Make the key" }).click();
  // It is a key of another curve, and that is said beside the field.
  await page.getByText("This is a private key, but not").waitFor();
  await page.getByRole("combobox", { name: "Algorithm" }).click();
  await page.getByRole("option", { name: "ECDSA P-256" }).click();
  await page.getByRole("button", { name: "Make the key" }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" });

  await menu(page, "releases", "Take the key out");
  await fine(page, "keys-export");
  await page.getByRole("button", { name: "Show the key" }).click();
  await page.getByText("BEGIN PRIVATE KEY").waitFor();
  await page.keyboard.press("Escape");
  await menu(page, "releases", "Public key");
  await page.getByText("BEGIN PUBLIC KEY").waitFor();
  await page.keyboard.press("Escape");

  await menu(page, "releases", "Edit");
  await page.getByRole("switch", { name: "May leave this server" }).click();
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await page.getByRole("button", { name: "More for releases" }).click();
  await page.getByRole("menuitem", { name: "Versions" }).waitFor();
  expect(await page.getByRole("menuitem", { name: "Take the key out" }).count()).toBe(0);
  await page.context().close();
}, 60_000);

test("a key is deleted by its name and kept again, in Arabic on a phone", async () => {
  await me.call(keys.create, { ...at, body: { name: "old-files", description: "ملفات السنة الماضية" } });
  const page = await hirz.open({ as: me, language: "ar", viewport: { width: 390, height: 844 }, ...sharp });
  await page.goto("/projects/shop/keys");
  await page.getByRole("button", { name: "المزيد لـ old-files" }).click();
  await page.getByRole("menuitem", { name: "إزالة" }).click();
  const sure = page.getByRole("dialog").or(page.getByRole("alertdialog"));
  await sure.getByRole("textbox").fill("old-files");
  await fine(page, "keys-remove-ar");
  await sure.getByRole("button", { name: "إزالة" }).click();
  await page.getByText("سيُحذف", { exact: true }).waitFor();
  await fine(page, "keys-ar");
  await page.getByRole("button", { name: "أبقِه" }).click();
  await page.getByText("سيُحذف", { exact: true }).waitFor({ state: "detached" });
  expect((await me.call(keys.get, { ...at, key: "old-files" })).state).toBe("on");
  await page.context().close();
}, 60_000);

test("whoever may only read sees the keys and no button that would be refused", async () => {
  const omar = await join(hirz, me, "Omar");
  await me.call(contract.projects.grant, {
    ...at,
    body: {
      principal: { kind: "user", id: omar.person.id },
      rules: [{ effect: "allow", actions: ["project.read", "keys.read"] }],
    },
  });
  const page = await hirz.open({ as: omar });
  await page.goto("/projects/shop/keys");
  await page.getByText("cards").first().waitFor();
  for (const name of ["New key", "Try it"]) expect(await page.getByRole("button", { name }).count()).toBe(0);
  await page.getByRole("button", { name: "More for cards" }).click();
  await page.getByRole("menuitem", { name: "Versions" }).waitFor();
  expect(await page.getByRole("menuitem").count()).toBe(1);
  await page.context().close();
}, 60_000);
