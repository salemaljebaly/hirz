import { afterAll, beforeAll, expect, test } from "bun:test";
import { X509Certificate } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { $ } from "bun";
import type { Page } from "playwright-core";
import { runSearch } from "../../apps/api/src/modules/certificates/search/run";
import { accessibilityProblems, sidewaysScroll, type TestBrowser, testBrowser } from "../support/browser";
import { join as invite, owner } from "../support/server";

let hirz: TestBrowser;
let me: Awaited<ReturnType<typeof owner>>;
const { certificates, certificateProfiles } = contract;
const at = { project: "shop" };
const pictures = process.env.PICTURES;
const sharp = pictures ? { deviceScaleFactor: 2 } : {};
beforeAll(async () => {
  hirz = await testBrowser();
  me = await owner(hirz, "Lina");
  await me.call(contract.projects.create, { body: { name: "Shop" } });
}, 240_000);
afterAll(() => hirz.stop(), 60_000);

async function fine(page: Page, name: string) {
  await page.waitForTimeout(250);
  if (pictures) {
    mkdirSync(pictures, { recursive: true });
    await page.screenshot({ path: `${pictures}/${name}.png` });
  }
  expect([name, await accessibilityProblems(page), await sidewaysScroll(page)]).toEqual([name, [], 0]);
  expect(hirz.problems.splice(0)).toEqual([]);
}
const saved = async (page: Page, press: () => Promise<void>, count = 1) => {
  const files: Record<string, Buffer> = {};
  const all = new Promise<void>((done) =>
    page.on("download", async (download) => {
      files[download.suggestedFilename()] = readFileSync(await download.path());
      if (Object.keys(files).length === count) done();
    }),
  );
  await press();
  await all;
  page.removeAllListeners("download");
  return files;
};

test("an authority from one form, a certificate from one name, and its files, renewal and end", async () => {
  const page = await hirz.open({ as: me, ...sharp });
  await page.goto("/projects/shop/certificates");
  await page.getByText("Certificates that renew themselves").waitFor();
  await fine(page, "certificates-empty");
  await page.getByRole("button", { name: "Make an authority" }).click();
  await page.getByLabel(/Only for these names/).fill("shop.internal");
  await fine(page, "certificates-start");
  await page.getByRole("button", { name: "Make it" }).click();

  await page.getByRole("button", { name: "New certificate" }).click();
  await page.getByLabel("Names").fill("api.elsewhere.com");
  await page.getByRole("button", { name: "Make it" }).click();
  await page.getByText(/may not sign for/).waitFor();
  await page.getByLabel("Names").fill("api.shop.internal\nwww.shop.internal");
  await fine(page, "certificates-new");
  await page.getByRole("button", { name: "Make it" }).click();

  // It opens by itself, with its files one click away.
  await page.getByRole("button", { name: "Download" }).waitFor();
  await fine(page, "certificates-details");
  const [one] = (await me.call(certificates.list, { ...at, query: {} })).items;
  expect(one).toMatchObject({ names: ["api.shop.internal", "www.shop.internal"], state: "good" });
  await page.getByRole("button", { name: "Download" }).click();
  await page.getByText("nginx, Caddy, Apache").waitFor();
  await fine(page, "certificates-download");
  const files = await saved(
    page,
    () => page.getByRole("dialog").last().getByRole("button", { name: "Download" }).click(),
    2,
  );
  const leaf = new X509Certificate(files["api.shop.internal.crt"]!);
  expect(leaf.subjectAltName).toBe("DNS:api.shop.internal, DNS:www.shop.internal");
  expect(files["api.shop.internal.key"]!.toString()).toStartWith("-----BEGIN ");
}, 90_000);

test("the list, the authorities with what a computer has to trust, and the rules", async () => {
  const page = await hirz.open({ as: me, ...sharp });
  await page.goto("/projects/shop/certificates");
  await page.getByText("api.shop.internal").first().waitFor();
  await fine(page, "certificates-list");
  await page.getByRole("tab", { name: "Authorities and rules" }).click();
  await page.getByText("Signs for the root").waitFor();
  await fine(page, "certificates-authorities");

  await page.getByRole("button", { name: "Trust it" }).first().click();
  await page.getByRole("button", { name: "Download the root" }).waitFor();
  await fine(page, "certificates-trust");
  const [root] = Object.values(
    await saved(page, () => page.getByRole("button", { name: "Download the root" }).click()),
  );
  const { issuer, subject, ca } = new X509Certificate(root!);
  expect([issuer === subject, ca]).toEqual([true, true]);
  await page.keyboard.press("Escape");

  const alerts = page.locator("section", { has: page.getByRole("heading", { name: "Alerts" }) });
  await alerts.getByText("Days before the end: 30, 14, 7, and 1").waitFor();
  await alerts.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Days before the end").fill("60, 400");
  await page.getByText("Write up to ten numbers").waitFor();
  await page.getByLabel("Days before the end").fill("7, 60");
  await fine(page, "certificates-alerts");
  await page.getByRole("button", { name: "Save" }).click();
  await alerts.getByText("Days before the end: 60 and 7").waitFor();

  await page.getByRole("button", { name: "New rule" }).click();
  await page.getByLabel("Name", { exact: true }).fill("phones");
  await page.getByLabel(/Only for these names/).fill("phones.shop.internal");
  await page.getByLabel("Good for (days)").fill("30");
  await page.getByRole("switch", { name: "Somebody has to say yes first" }).click();
  await fine(page, "certificates-rule");
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByText("Needs a yes").waitFor();
  const rules = (await me.call(certificateProfiles.list, at)).items;
  expect(rules.find(({ name }) => name === "phones")).toMatchObject({
    ...{ permitted: ["phones.shop.internal"], days: 30, usages: ["server", "client"] },
    steps: [{ approvers: [], needed: 1 }],
  });
}, 90_000);

test("somebody asks, somebody else reads what is asked for and says yes, and the certificate is there", async () => {
  const adam = await invite(hirz, me, "Adam");
  await me.call(contract.projects.grant, {
    ...at,
    body: {
      principal: { kind: "user", id: adam.person.id },
      rules: [{ effect: "allow", actions: ["project.read", "certificates.read", "certificates.issue"] }],
    },
  });
  const page = await hirz.open({ as: adam, ...sharp });
  await page.goto("/projects/shop/certificates");
  await page.getByRole("button", { name: "New certificate" }).click();
  await page.getByRole("combobox", { name: "Rule" }).click();
  await page.getByRole("option", { name: "phones" }).click();
  await page.getByLabel("Names").fill("desk.phones.shop.internal");
  await page.getByLabel(/What is it for/).fill("The phone at the entrance");
  await page.getByRole("button", { name: "Ask for it" }).click();
  await page.getByText("Somebody has to say yes first. The certificate").waitFor();

  const boss = await hirz.open({ as: me, ...sharp });
  await boss.goto("/requests");
  await boss.getByText("The phone at the entrance").click();
  await boss.getByText("desk.phones.shop.internal").waitFor();
  await fine(boss, "certificates-request");
  await boss.getByRole("button", { name: "Approve" }).first().click();
  await boss.getByRole("dialog").getByRole("button", { name: "Approve" }).click();
  await boss.goto("/projects/shop/certificates");
  await boss.getByText("desk.phones.shop.internal").waitFor();
}, 90_000);

test("a web server and a printer get their own access, shown once with what to write into them", async () => {
  const page = await hirz.open({ as: me, ...sharp });
  await page.goto("/projects/shop/certificates?view=programs");
  await page.getByText("Web servers and devices can fetch certificates themselves").waitFor();
  await fine(page, "programs-empty");
  await page.getByRole("button", { name: "Add a program" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Shop front");
  await page.getByRole("combobox", { name: "Rule" }).click();
  await page.getByRole("option", { name: "default" }).click();
  await fine(page, "programs-new");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.getByText("Shop front is ready").waitFor();
  const [web] = (await me.call(contract.certificateClients.list, at)).items;
  expect(web).toMatchObject({ name: "Shop front", kind: "acme", prove: false, open: false });
  const ready = page.getByRole("dialog");
  expect(await ready.innerText()).toContain(web!.address);
  await ready.getByText("issuer acme").waitFor();
  await fine(page, "programs-ready");
  for (const [tab, words] of [
    ["certbot", "--eab-kid"],
    ["Kubernetes", "externalAccountBinding"],
  ] as const) {
    await page.getByRole("tab", { name: tab }).click();
    await ready.getByText(words).waitFor();
  }
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByText("never used").waitFor();

  // Whoever comes without a key has to prove the names, so the second switch follows the first.
  await page.getByRole("button", { name: "Add a program" }).click();
  await page.getByRole("button", { name: /Proof of the names/ }).click();
  await page.getByRole("switch", { name: "Without a key" }).click();
  expect(await page.getByRole("switch", { name: "It has to prove its names" }).isChecked()).toBe(true);
  await page.getByRole("combobox", { name: "What it is" }).click();
  await page.getByRole("option", { name: "Phone, printer or router" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Printers");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await ready.getByText("pki --scepca").waitFor();
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByText("Phone, printer or router").waitFor();
  await fine(page, "programs-list");

  await page.getByRole("button", { name: "Remove Printers" }).click();
  await page.getByText("It gets no certificate any more").waitFor();
  await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
  await page.getByText("Phone, printer or router").waitFor({ state: "detached" });

  const arabic = await hirz.open({
    ...{ as: me, language: "ar", theme: "dark", viewport: { width: 390, height: 844 } },
    ...sharp,
  });
  await arabic.goto("/projects/shop/certificates?view=programs");
  await arabic.getByText("Shop front").waitFor();
  await fine(arabic, "programs-list-ar");
  await arabic.getByRole("button", { name: "إضافة برنامج" }).click();
  await fine(arabic, "programs-new-ar");
}, 90_000);

test("a search finds what a server shows, says where, and puts it into the list", async () => {
  hirz.config.HIRZ_ALLOW_PRIVATE_TARGETS = true;
  const folder = mkdtempSync(join(tmpdir(), "hirz-found-"));
  const [key, cert] = [`${folder}/key.pem`, `${folder}/cert.pem`];
  const days = ["-days", "20", "-subj", "/CN=old-shop.example", "-addext", "subjectAltName=DNS:old-shop.example"];
  await $`openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes ${days} -keyout ${key} -out ${cert}`.quiet();
  const shop = Bun.serve({ port: 0, tls: { key: Bun.file(key), cert: Bun.file(cert) }, fetch: () => new Response() });
  const look = async () => {
    const { items } = await me.call(contract.certificateSearches.list, at);
    await Promise.all(items.map(({ id }) => runSearch(hirz.services, { id })));
  };
  const page = await hirz.open({ as: me, ...sharp });
  await page.goto("/projects/shop/certificates?view=searches");
  await page.getByText("Find certificates that nobody has written down").waitFor();
  await fine(page, "searches-empty");
  await page.getByRole("button", { name: "Find certificates" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Shop servers");
  await page.getByLabel("Addresses").fill("two words of nothing!");
  await page.getByRole("button", { name: "Look", exact: true }).click();
  await page.getByText(/is not a name, an address/).waitFor();
  await page.getByLabel("Addresses").fill(`127.0.0.1:${shop.port}\nlocalhost:1`);
  await page.getByRole("button", { name: /Ports, several names/ }).click();
  await fine(page, "searches-new");
  await page.getByRole("button", { name: "Look", exact: true }).click();
  await page.getByText("Looking", { exact: true }).waitFor();
  await look();
  await page.getByRole("button", { name: "1 certificate" }).waitFor();
  await page.getByText("It is looking").waitFor({ state: "detached" });
  await fine(page, "searches-list");
  await page.getByRole("button", { name: "1 certificate" }).click();
  await page.getByRole("button", { name: "old-shop.example" }).click();
  await page.getByText("Where it is").waitFor();
  await page.getByText(`127.0.0.1:${shop.port}`).waitFor();
  await fine(page, "searches-details");

  // A change keeps what the form shows, and a server that is off keeps its certificate.
  const port = shop.port;
  shop.stop(true);
  const arabic = await hirz.open({
    ...{ as: me, language: "ar", theme: "dark", viewport: { width: 390, height: 844 } },
    ...sharp,
  });
  await arabic.goto("/projects/shop/certificates?view=searches");
  await arabic.getByRole("button", { name: "تعديل Shop servers" }).click();
  expect(await arabic.getByLabel("العناوين").inputValue()).toBe(`127.0.0.1:${port}\nlocalhost:1`);
  await fine(arabic, "searches-edit-ar");
  await arabic.getByRole("button", { name: "حفظ" }).click();
  await arabic.getByRole("button", { name: "إعادة البحث في Shop servers" }).click();
  await arabic.getByText("يبحث الآن").waitFor();
  await look();
  await arabic.getByText("يبحث الآن").waitFor({ state: "detached" });
  await arabic.getByRole("button", { name: "شهادة واحدة" }).waitFor();
  await fine(arabic, "searches-list-ar");
  await arabic.getByRole("button", { name: "احذف Shop servers" }).click();
  await arabic.getByRole("dialog").getByRole("button", { name: "إزالة" }).click();
  await arabic.getByText("اعثر على الشهادات التي لم يسجلها أحد").waitFor();
}, 90_000);

test("renew and revoke, on a telephone, in the dark and in Arabic", async () => {
  const page = await hirz.open({
    ...{ as: me, language: "ar", theme: "dark", viewport: { width: 390, height: 844 } },
    ...sharp,
  });
  await page.goto("/projects/shop/certificates");
  await page.getByText("api.shop.internal").first().click();
  await page.getByRole("button", { name: "تجديد", exact: true }).click();
  await page.getByRole("dialog").last().getByRole("button", { name: "تجديد", exact: true }).click();
  await page.getByText("النسخة 2").waitFor();
  await fine(page, "certificates-details-ar");
  await page.getByRole("button", { name: "إبطال الشهادة" }).click();
  await page.getByText("كل برنامج يسأل").waitFor();
  await fine(page, "certificates-revoke-ar");
  await page.getByRole("dialog").last().getByRole("button", { name: "إبطال الشهادة" }).click();
  await page.getByText("مُبطلة").first().waitFor();
  await page.goto("/projects/shop/certificates?view=authorities");
  await page.getByText("توقّع باسم الجذر").waitFor();
  await fine(page, "certificates-authorities-ar");
}, 60_000);
