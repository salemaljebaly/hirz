import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { contract } from "@hirz/contracts";
import { $ } from "bun";
import type { Page } from "playwright-core";
import { serveKmip } from "../../apps/api/src/modules/kmip/server";
import { accessibilityProblems, sidewaysScroll, type TestBrowser, testBrowser } from "../support/browser";
import { Wire } from "../support/kmip";
import { join, owner } from "../support/server";

let hirz: TestBrowser;
let door: Awaited<ReturnType<typeof serveKmip>>;
let me: Awaited<ReturnType<typeof owner>>;
const { keys } = contract;
const at = { project: "shop" };
const pictures = process.env.PICTURES;
const sharp = pictures ? { deviceScaleFactor: 2 } : {};
beforeAll(async () => {
  hirz = await testBrowser({ HIRZ_KMIP_PORT: "5696", HIRZ_KMIP_NAMES: "kms.internal, localhost" });
  door = await serveKmip(hirz.services, 0);
  me = await owner(hirz, "Lina");
  await me.call(contract.projects.create, { body: { name: "Shop" } });
}, 240_000);
afterAll(async () => {
  await door.stop();
  await hirz.stop();
}, 60_000);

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

test("software is signed: the certificate takes one click, and nobody signs before somebody else said yes", async () => {
  const omar = await join(hirz, me, "Omar");
  await me.call(contract.projects.grant, {
    ...at,
    body: { principal: { kind: "user", id: omar.person.id }, role: "admin" },
  });
  const page = await hirz.open({ as: me, ...sharp });
  await page.goto("/projects/shop/keys");
  await page.getByRole("button", { name: "New key" }).click();
  await page.getByRole("combobox", { name: "What is it for?" }).click();
  await page.getByRole("option", { name: "Signing" }).click();
  await page.getByRole("combobox", { name: "What do you sign?" }).click();
  await page.getByRole("option", { name: "Programs, jars and images" }).click();
  await page.getByLabel("Name").fill("desktop");
  await page.getByRole("switch", { name: "Somebody has to say yes first" }).click();
  await fine(page, "signing-key");
  await page.getByRole("button", { name: "Make the key" }).click();
  await page.getByText("Needs a yes").waitFor();

  await menu(page, "desktop", "Sign software");
  await page.getByLabel("Name of the signer").fill("Shop Ltd");
  await fine(page, "signing-start");
  // There is no authority yet, and nobody has to know that.
  await page.getByRole("button", { name: "Make the certificate" }).click();
  await page.getByText("It has a certificate").waitFor();
  const { items } = await me.call(keys.signers, at);
  expect(items.find(({ name }) => name === "desktop")!.certificate).toContain("BEGIN CERTIFICATE");

  await page.getByLabel("What do you want to sign?").fill("Version 2.4 for the shops");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await page.getByText("Your request waits").waitFor();
  await page.getByText("hirz sign jar shop.jar desktop").waitFor();
  await fine(page, "signing-asked");

  const his = await hirz.open({ as: omar, language: "ar", ...sharp });
  await his.goto("/requests");
  await his.getByText("Version 2.4 for the shops").click();
  await his.getByText("التواقيع المطلوبة").waitFor();
  await fine(his, "signing-request-ar");
  await his.getByRole("button", { name: "موافقة" }).first().click();
  await his.getByRole("dialog").getByRole("button", { name: "موافقة" }).click();
  await his.getByRole("dialog").waitFor({ state: "detached" });
  await his.goto("/projects/shop/keys");
  await his.getByRole("button", { name: "المزيد لـ desktop" }).click();
  await his.getByRole("menuitem", { name: "توقيع البرامج" }).click();
  await his.getByText("توقيع واحد").waitFor();
  await fine(his, "signing-ar");
  await his.getByRole("button", { name: "احذف Lina" }).click();
  await his.getByText("توقيع واحد").waitFor({ state: "detached" });
  expect((await me.call(keys.permits, { ...at, key: "desktop" })).items).toEqual([]);
  await his.context().close();

  // One for everybody is asked for elsewhere.
  await me.call(keys.create, { ...at, body: { name: "public", kind: "rsa-pkcs1-3072" } });
  await page.keyboard.press("Escape");
  await page.reload();
  await menu(page, "public", "Sign software");
  await page.getByRole("button", { name: "It is for everybody" }).click();
  await page.getByLabel("Country").fill("ly");
  await page.getByRole("button", { name: "Make the request" }).click();
  await page.getByText("BEGIN CERTIFICATE REQUEST").waitFor();
  await fine(page, "signing-elsewhere");
  await page.context().close();
}, 90_000);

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

test("a database gets its files, keeps its key here, and is locked out again", async () => {
  await me.call(contract.projects.create, { body: { name: "Orders" } });
  const project = "orders";
  const page = await hirz.open({ as: me, ...sharp });
  const card = (name: string) => page.locator("section").filter({ hasText: name }).last();
  await page.goto("/projects/orders/keys");
  await page.getByText("Encrypt without keeping a key").waitFor();
  expect(await page.getByText("Databases and storage systems").count()).toBe(0);
  await page.getByRole("button", { name: /databases that keep their keys here/ }).click();
  await page.getByRole("button", { name: "Connect one" }).click();
  await page.getByLabel("Name").fill("Orders database");
  await fine(page, "kmip-new");
  await page.getByRole("button", { name: "Make the certificate" }).click();
  await page.getByText("Orders database can connect").waitFor();
  await page.getByText("--kmipClientCertificateFile orders-database.pem").waitFor();
  await fine(page, "kmip-files");
  const save = async (button: string) => {
    const [file] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: button }).click(),
    ]);
    return [file.suggestedFilename(), await Bun.file(await file.path()).text()] as const;
  };
  const [own, both] = await save("Certificate and key");
  const [other, authority] = await save("Whom it trusts");
  expect([own, other]).toEqual(["orders-database.pem", "hirz-kmip-authority.pem"]);
  await page.getByRole("button", { name: "Done" }).click();

  // The same file is both the certificate and the key, as databases take it.
  const wire = await Wire.open(door.port, { authority, certificate: both, key: both });
  const id = await wire.key();
  await page.reload();
  await page.getByText("One key").waitFor();
  await page.getByText("orders-database").waitFor();
  await page.getByText("For a database").waitFor();
  await fine(page, "kmip-in-use");
  await page.getByRole("button", { name: "More for orders-database", exact: true }).click();
  expect(await page.getByRole("menuitem", { name: "New version now" }).count()).toBe(0);
  await page.keyboard.press("Escape");

  await menu(page, "Orders database", "New certificate");
  await page.getByRole("switch", { name: /End the ones before/ }).click();
  await fine(page, "kmip-renew");
  await page.getByRole("button", { name: "Make the certificate" }).click();
  await page.getByText("Orders database can connect").waitFor();
  await page.getByRole("button", { name: "Done" }).click();
  expect((await wire.one("get")).refused).toBe("authenticationNotSuccessful");

  // Someone who starts with easy mode sees what is in use, in their language and on a phone.
  const phone = await hirz.open({ as: me, language: "ar", viewport: { width: 390, height: 844 }, ...sharp });
  await phone.goto("/projects/orders/keys");
  await phone.getByText("قواعد البيانات وأنظمة التخزين").waitFor();
  await fine(phone, "kmip-ar-phone");

  await menu(page, "Orders database", "Remove");
  await page.getByRole("textbox").fill("Orders database");
  await fine(page, "kmip-remove");
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await card("Orders database").waitFor({ state: "detached" });
  expect((await me.call(keys.get, { project, key: id })).kmip).toEqual({ client: null, stage: "active" });
}, 60_000);
