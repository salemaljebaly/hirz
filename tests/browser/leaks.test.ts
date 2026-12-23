import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { testDatabaseUrl } from "@hirz/config";
import { contract } from "@hirz/contracts";
import type { Page } from "playwright-core";
import { runRotation } from "../../apps/api/src/modules/rotations/engine";
import { dueRepositories, readRepository } from "../../apps/api/src/modules/scanning/read";
import { accessibilityProblems, type TestBrowser, testBrowser } from "../support/browser";
import { ask, customer, fails } from "../support/customer";
import { newSecret } from "../support/leak-story";
import { repository } from "../support/repository";
import { owner } from "../support/server";
import { repositoryHosts } from "../support/services/repositories";

const { repositories, rotations, secrets } = contract;
const project = "shop";
const pictures = process.env.PICTURES;
const sharp = pictures ? { deviceScaleFactor: 2 } : {};
const host = repositoryHosts.github();
const [code, site] = [repository(), repository()];
const roles: string[] = [];
let hirz: TestBrowser;
let me: Awaited<ReturnType<typeof owner>>;
let shop: Awaited<ReturnType<typeof customer>>;
let leaked: { user: string; password: string };

beforeAll(async () => {
  [hirz, shop] = await Promise.all([testBrowser({ HIRZ_ALLOW_PRIVATE_TARGETS: "true" }), customer()]);
  hirz.road.use({ routes: host.routes });
  me = await owner(hirz, "Lina");
  await me.call(contract.projects.create, { body: { name: "Shop" } });
  const { id: connection } = await me.call(contract.connections.create, {
    body: { kind: "postgresql", name: "Shop database", settings: shop.settings },
  });
  roles.push(...["blue", "green"].map((name) => `${shop.database}_${name}`));
  for (const name of roles) await ask(shop.url, `create role ${name} login password 'x'`);
  const { id } = await me.call(rotations.create, {
    project,
    body: {
      ...{ name: "Shop database user", kind: "postgres-credentials", connection, environment: "prod" },
      settings: { accounts: roles },
    },
  });
  await runRotation(hirz.services, { id });
  leaked = {
    user: (await secretValue("prod", "POSTGRES_USER"))!,
    password: (await secretValue("prod", "POSTGRES_PASSWORD"))!,
  };
  const mailing = newSecret();
  await me.call(secrets.write, {
    project,
    body: { environment: "dev", secrets: [{ name: "MAIL_TOKEN", value: mailing }] },
  });
  code.write("src/index.ts", "export {};\n");
  code.commit("first");
  code.write("deploy/prod.env", `POSTGRES_USER=${leaked.user}\nPOSTGRES_PASSWORD=${leaked.password}\n`);
  code.commit("get it to run", "Omar Example");
  code.write("scripts/mail.ts", `const token = "${mailing}";\n`);
  code.write("test/fixture.ts", `export const github = "${newSecret()}";\n`);
  code.write("legacy/ftp.php", `<?php\n$ftp_password = 'Kd8vQz2mTr5x';\n`);
  code.commit("mail and tests", "Sara Example");
  site.write("index.html", "<h1>Shop</h1>\n");
  site.commit("first");
  host.add("42", "acme/shop", code);
  host.add("43", "acme/website", site);
}, 240_000);
afterAll(async () => {
  await hirz.stop();
  await shop.drop();
  for (const name of roles) await ask(testDatabaseUrl(), `drop role if exists ${name}`);
  code.remove();
  site.remove();
});

const secretValue = async (environment: string, name: string) =>
  (await me.call(secrets.list, { project, query: { environment, reveal: "true" } })).items.find(
    (one) => one.name === name,
  )?.value;
const asUser = (user: string, password: string) =>
  ask({ host: shop.host, port: shop.port, database: shop.database, user, password }, "select 1");
/** What a worker does. */
const readAll = async () => {
  for (const { id } of (await me.call(repositories.list, { project })).items)
    await readRepository(hirz.services, { id });
};
/** Nothing went wrong on the page, and what is open can be used by everybody. */
async function fine(page: Page, name: string) {
  await page.waitForTimeout(250);
  if (pictures) {
    mkdirSync(pictures, { recursive: true });
    await page.screenshot({ path: `${pictures}/${name}.png` });
  }
  expect([name, await accessibilityProblems(page)]).toEqual([name, []]);
  expect(hirz.problems.splice(0)).toEqual([]);
}

test("from nothing to a repository that is read, without leaving the page", async () => {
  const page = await hirz.open({ as: me, ...sharp });
  await page.goto(`/projects/${project}`);
  await page.getByRole("link", { name: "Leaks" }).click();
  await page.getByText("Find out whether a secret has leaked").waitFor();
  await fine(page, "leaks-empty");
  await page.getByRole("button", { name: "Add repositories" }).click();
  await page.getByRole("button", { name: /^Connect/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "GitHub", exact: true }).click();
  await page.getByLabel("Token").fill(String(host.connection[1].token));
  await page.getByRole("button", { name: "Try and connect" }).click();
  await page.getByRole("checkbox", { name: "acme/shop" }).waitFor();
  await page.getByRole("checkbox", { name: "All of these" }).click();
  await fine(page, "leaks-add");
  await page.getByRole("button", { name: "Read 2 repositories" }).click();
  await page.getByText("Reading the history").waitFor();
  await readAll();
  await page.getByRole("button", { name: "POSTGRES_PASSWORD" }).waitFor();
  expect(await page.getByRole("row").count()).toBe(5);
  await fine(page, "leaks-list");
  await page.getByRole("tab", { name: "Repositories" }).click();
  await page.getByRole("button", { name: "4 findings" }).waitFor();
  await fine(page, "leaks-repositories");
  await page.context().close();
}, 120_000);

test("from a finding to a rotated credential in one screen", async () => {
  expect(await asUser(leaked.user, leaked.password)).toBeTruthy();
  const page = await hirz.open({ as: me, ...sharp });
  await page.goto(`/projects/${project}/leaks`);
  await page.getByRole("button", { name: "POSTGRES_PASSWORD" }).click();
  await page.getByText("Omar Example").last().waitFor();
  await fine(page, "leak-rotation");
  const address = page.url();
  await page.getByRole("button", { name: "Change it now" }).click();
  await page.getByText("A new one is being made").waitFor();
  const [rotation] = (await me.call(rotations.list, { project })).items;
  await runRotation(hirz.services, { id: rotation!.id });
  // The second run ends the old one, which nobody waits for any more.
  await runRotation(hirz.services, { id: rotation!.id });
  await page.getByText("It opens nothing any more").waitFor();
  expect(page.url()).toBe(address);
  await fine(page, "leak-changed");
  // That is true at the database, too.
  expect(await fails(asUser(leaked.user, leaked.password))).toContain("password authentication failed");
  const [user, password] = [await secretValue("prod", "POSTGRES_USER"), await secretValue("prod", "POSTGRES_PASSWORD")];
  expect(password).not.toBe(leaked.password);
  await asUser(user!, password!);
  await page.context().close();
}, 120_000);

test("a secret that nothing rotates gets its new value in the same place", async () => {
  const page = await hirz.open({ as: me, ...sharp });
  await page.goto(`/projects/${project}/leaks`);
  await page.getByRole("button", { name: "MAIL_TOKEN" }).click();
  await page.getByRole("button", { name: "Make one" }).click();
  const value = await page.getByLabel("New value for MAIL_TOKEN").inputValue();
  expect(value).toMatch(/^[\w]{32}$/);
  await fine(page, "leak-new-value");
  await page.getByRole("button", { name: "Save it" }).click();
  await page.getByText("It opens nothing any more").waitFor();
  expect(await secretValue("dev", "MAIL_TOKEN")).toBe(value);
  await dueRepositories(hirz.services);
  await page.goto(`/projects/${project}/events`);
  await page.getByText(/GitHub token.* that leaked into .*acme\/shop.* opens nothing any more/).waitFor();
  await page.getByText(/4 secrets leaked into .*acme\/shop/).waitFor();
  await fine(page, "leak-events");
  await page.context().close();
}, 120_000);

test("what is known only to people is closed by them, on a phone and in Arabic too", async () => {
  const page = await hirz.open({
    ...{ as: me, language: "ar", theme: "dark", viewport: { width: 390, height: 844 } },
    ...sharp,
  });
  await page.goto(`/projects/${project}/leaks`);
  await page.getByRole("button", { name: "ftp_password" }).click();
  await page.getByRole("dialog").getByText("كلمة مرور", { exact: true }).waitFor();
  await fine(page, "leak-elsewhere-ar");
  await page.getByRole("button", { name: "غيّرته" }).click();
  await page.getByText("لم يعد يفتح شيئًا").waitFor();
  await page.getByRole("button", { name: "إغلاق" }).click();
  await page.getByRole("button", { name: "GitHub token" }).click();
  await page.getByRole("button", { name: "يمكن أن يبقى" }).click();
  await page.getByLabel("لماذا يمكن أن يبقى").fill("مجرد مثال");
  await fine(page, "leak-stay-ar");
  await page.getByRole("button", { name: "يمكن أن يبقى" }).click();
  await page.getByText("قال أحدهم إنه يمكن أن يبقى").waitFor();
  await page.getByRole("button", { name: "إغلاق" }).click();
  await page.getByText("لا يوجد سر يحتاج حلًا").waitFor();
  await page.getByRole("combobox", { name: "الحالة" }).click();
  await page.getByRole("option", { name: "الكل" }).click();
  await page.getByRole("button", { name: "ftp_password" }).waitFor();
  await fine(page, "leaks-list-ar");
  await page.context().close();
}, 120_000);
