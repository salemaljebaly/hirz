import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { type TestBrowser, testBrowser } from "../support/browser";
import { mobileFiles } from "../support/mobile";
import { type Client, owner } from "../support/server";
import { appleStandIn } from "../support/services/app-store-connect";

let hirz: TestBrowser;
let files: Awaited<ReturnType<typeof mobileFiles>>;
let me: Client;
const project = "shop";
beforeAll(async () => {
  [hirz, files] = await Promise.all([testBrowser(), mobileFiles()]);
  me = await owner(hirz, "Lina");
  await me.call(contract.projects.create, { body: { name: "Shop" } });
}, 240_000);
afterAll(async () => {
  await hirz.stop();
  await files.remove();
});
const noProblems = () => expect(hirz.problems.splice(0)).toEqual([]);
const chosen = ({ name, data }: { name: string; data: string }) => ({
  name,
  mimeType: "application/octet-stream",
  buffer: Buffer.from(data, "base64"),
});
const inDev = async (path: string, name: string) =>
  me.call(contract.secrets.get, { project, name, query: { environment: "dev", path, reveal: true } });

test("the files of an app are dropped together, say what they are, and the page shows what signs it", async () => {
  const team = "AB12CD34EF";
  const certificate = await files.certificate(team, 20, "p12-pass");
  const [keystore, profile, storeKey] = await Promise.all([
    files.keystore("upload.jks", "store-pass", "upload"),
    files.profile("com.harborcoffee.shop", team, 200, certificate),
    files.storeKey("2X9R4HXF34"),
  ]);
  const page = await hirz.open({ as: me });
  await page.goto("/projects/shop");
  await page.getByRole("link", { name: "Mobile apps" }).click();
  await page.getByText("Nothing signs an app in Development yet").waitFor();
  await page.getByRole("button", { name: "Add signing files" }).click();
  const window = page.getByRole("dialog");
  await window
    .locator("input[type=file]")
    .setInputFiles(
      [keystore, certificate.file, profile.file, storeKey, { name: "notes.txt", data: "aGVsbG8=" }].map(chosen),
    );
  await window.getByText("This does not sign an app.").waitFor();
  const save = window.getByRole("button", { name: "Save" });
  expect(await save.isDisabled()).toBe(true);
  await window.getByRole("button", { name: "Remove notes.txt" }).click();
  const row = (name: string) => window.getByRole("listitem").filter({ hasText: name });
  const password = row("upload.jks").getByLabel("Password of this file");
  await password.fill("wrong");
  await password.press("Enter");
  await window.getByText("The password does not open the file.").waitFor();
  await password.fill("store-pass");
  await password.press("Enter");
  await row("upload.jks").getByText("Harbor Coffee").waitFor();
  await row("distribution.p12").getByLabel("Password of this file").fill("p12-pass");
  await row("distribution.p12").getByRole("button", { name: "Open" }).click();
  await row("distribution.p12").getByText(certificate.name).waitFor();
  expect(await window.getByLabel("Key ID").inputValue()).toBe("2X9R4HXF34");
  await window.getByLabel("Issuer ID").fill("69a6de70-0000-47e3-e053-5b8c7c11a4d1");
  await save.click();
  await page.getByText("Saved. The next build uses them").waitFor();
  await page.getByText("com.harborcoffee.shop", { exact: true }).waitFor();
  await page.getByText("IOS_CERTIFICATE ends in less than 30 days.").waitFor();
  expect((await inDev("/", "ANDROID_KEYSTORE")).value).toBe(keystore.data);
  expect((await inDev("/", "IOS_CERTIFICATE_PASSWORD")).value).toBe("p12-pass");

  await page.getByRole("button", { name: "How to build" }).click();
  await page.getByText("hirz mobile run -- flutter build appbundle").waitFor();
  noProblems();
  await page.context().close();
}, 90_000);

test("the key of a keystore with a password of its own is asked for, and a new keystore is made for a second app", async () => {
  const old = await files.keystore("old.jks", "store-pass", "first", "key-pass");
  const page = await hirz.open({ as: me });
  await page.goto("/projects/shop/mobile?environment=dev");
  await page.getByRole("button", { name: "Add signing files" }).click();
  const window = page.getByRole("dialog");
  await window.locator("input[type=file]").setInputFiles([chosen(old)]);
  await window.getByLabel("Password of this file").fill("store-pass");
  await window.getByRole("button", { name: "Open" }).click();
  await window.getByLabel("Folder").fill("/old");
  await window.getByRole("button", { name: "Save" }).click();
  await window.getByLabel("Password of the key").fill("key-pass");
  await window.getByRole("button", { name: "Save" }).click();
  await page.getByText("Saved. The next build uses them").waitFor();
  expect((await inDev("/old", "ANDROID_KEY_PASSWORD")).value).toBe("key-pass");

  await page.getByRole("button", { name: "New Android keystore" }).click();
  await window.getByLabel("Whose app it is").fill("Harbor Riders");
  await window.getByLabel("Folder").fill("/driver");
  await window.getByRole("button", { name: "Make the keystore" }).click();
  await page.getByRole("heading", { name: "driver" }).waitFor();
  await page.getByText("Harbor Riders").waitFor();
  noProblems();
  await page.context().close();
}, 90_000);

test("any file becomes a secret, comes back the same, is replaced, and is named in the history", async () => {
  const page = await hirz.open({ as: me });
  await page.goto("/projects/shop?environment=staging");
  const bytes = Buffer.from([0, 255, 10, 13, 200, 1]);
  const file = (name: string, buffer: Buffer) => ({ name, mimeType: "application/octet-stream", buffer });
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Add a file as a secret" }).click();
  const window = page.getByRole("dialog");
  await window.locator("input[type=file]").setInputFiles([file("device-key.bin", bytes)]);
  expect(await window.getByLabel("Name", { exact: true }).inputValue()).toBe("DEVICE_KEY");
  await window.getByRole("button", { name: "Add 1 secret" }).click();
  const row = page.getByRole("row").filter({ hasText: "DEVICE_KEY" });
  await row.getByText("device-key.bin").waitFor();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    row.getByRole("button", { name: "Download device-key.bin" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("device-key.bin");
  expect(Buffer.from(await Bun.file(await download.path()).arrayBuffer())).toEqual(bytes);

  await row.getByRole("button", { name: "More actions" }).click();
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("menuitem", { name: "Replace the file" }).click(),
  ]);
  await chooser.setFiles([file("device-key-2.bin", Buffer.from("second"))]);
  await row.getByText("device-key-2.bin").waitFor();
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByText("Saved", { exact: true }).waitFor();
  const now = await me.call(contract.secrets.get, {
    project,
    name: "DEVICE_KEY",
    query: { environment: "staging", reveal: true },
  });
  expect(now).toMatchObject({ value: btoa("second"), file: { name: "device-key-2.bin", size: 6 } });

  await row.getByRole("button", { name: "DEVICE_KEY", exact: true }).click();
  await window.getByRole("tab", { name: "Versions" }).click();
  await window.getByText("device-key.bin").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "History" }).click();
  await page.getByRole("tab", { name: "Staging" }).click();
  await page.getByRole("button", { name: "No message" }).first().click();
  await window.getByRole("button", { name: "Show the values" }).click();
  await window.getByText("device-key-2.bin").waitFor();
  noProblems();
  await page.context().close();
}, 90_000);

test("with the key of App Store Connect the page shows what is missing at Apple, and makes it only when asked", async () => {
  const shop = "com.harborcoffee.shop";
  const apple = await appleStandIn(files);
  hirz.road.use({ routes: { "api.appstoreconnect.apple.com": apple.route } });
  apple.app(shop);
  apple.device("Phone of Sam", "00008110-000A1C2E3F80801E");
  const place = { environment: "dev", path: "/renewed" };
  await me.call(contract.mobile.ios, { project, body: { ...place, storeKey: apple.key, storeIssuer: apple.issuer } });
  const page = await hirz.open({ as: me });
  await page.goto("/projects/shop/mobile?environment=dev");
  await page.getByRole("heading", { name: "renewed" }).waitFor();
  await page.getByRole("button", { name: "Renew at Apple" }).last().click();
  const window = page.getByRole("dialog");
  await window.getByText("Choose the app that is to be signed.").waitFor();
  const action = window.getByRole("button", { name: "Do it at Apple" });
  expect(await action.isDisabled()).toBe(true);

  await window.getByRole("combobox", { name: "What the build is for" }).click();
  await page.getByRole("option", { name: "Ad hoc" }).click();
  await window.getByText("1 device", { exact: true }).waitFor();
  await window.getByLabel("Name of the device").fill("Phone of Lina");
  await window.getByLabel("UDID").fill("wrong");
  await window.getByRole("button", { name: "Add a device" }).click();
  await window.getByText("Enter a name and a UDID with 25 or 40 characters.").waitFor();
  await window.getByLabel("UDID").fill("00008110-000B1C2E3F80801E");
  await window.getByRole("button", { name: "Add a device" }).click();
  await window.getByRole("combobox", { name: "App", exact: true }).click();
  await page.getByRole("option", { name: shop }).click();
  await window.getByText("Make a new certificate").waitFor();
  await window.getByText("Make a new provisioning profile").waitFor();
  await window.getByRole("listitem").filter({ hasText: "Phone of Lina" }).waitFor();
  await window.getByRole("button", { name: `Remove ${shop}` }).waitFor();
  expect(apple.writes()).toEqual([]);

  await action.click();
  await page.getByText("Saved. The next build uses them").waitFor();
  expect(apple.writes()).toEqual(["POST /v1/devices", "POST /v1/certificates", "POST /v1/profiles"]);
  const { apps } = await me.call(contract.mobile.show, { project, query: { environment: "dev" } });
  expect(apps.find(({ path }) => path === "/renewed")?.ios?.profiles[0]?.profile).toMatchObject({
    ...{ app: shop, kind: "ad-hoc", devices: 2 },
  });
  noProblems();
  await page.context().close();
}, 90_000);
