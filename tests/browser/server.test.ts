import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { contract } from "@hirz/contracts";
import type { Page } from "playwright-core";
import { accessibilityProblems, sidewaysScroll, type TestBrowser, testBrowser } from "../support/browser";
import { secure } from "../support/second-factor";
import { type Client, owner } from "../support/server";

const { organizations } = contract;
let hirz: TestBrowser;
let runs: Client;
const pictures = process.env.PICTURES;
const sharp = pictures ? { deviceScaleFactor: 2 } : {};
beforeAll(async () => {
  hirz = await testBrowser();
  runs = await owner(hirz, "Lina");
}, 60_000);
afterAll(() => hirz.stop());

async function fine(page: Page, name: string) {
  await page.waitForTimeout(250);
  if (pictures) {
    mkdirSync(pictures, { recursive: true });
    await page.screenshot({ path: `${pictures}/${name}.png` });
  }
  expect([name, await accessibilityProblems(page)]).toEqual([name, []]);
  expect(await sidewaysScroll(page)).toBe(0);
}
const act = async (page: Page, name: string, what: string) => {
  await page.getByRole("button", { name: `More for ${name}` }).click();
  await page.getByRole("menuitem", { name: what, exact: true }).click();
};

test("whoever runs the server suspends an organisation, and its owner sees why", async () => {
  const boss = await owner(hirz, "Omar");
  const before = await hirz.open({ as: runs, ...sharp });
  await before.goto("/");
  await before.getByRole("button", { name: "Lina", exact: false }).last().click();
  await before.getByRole("menuitem", { name: "Manage the server" }).click();
  await before.getByRole("heading", { name: "Overview" }).waitFor();
  await before.getByText("You need a second factor before").waitFor();
  // It begins a new session, so the page is opened anew too.
  await secure(runs);
  const page = await hirz.open({ as: runs, ...sharp });
  await page.goto("/server");
  await page.getByText("Everybody can sign up").waitFor();
  await fine(page, "server-overview");

  await page.getByRole("link", { name: "Organisations" }).click();
  await act(page, "Omar Ltd", "Suspend");
  await page.getByLabel("Reason").fill("The invoice of November is open");
  await fine(page, "server-suspend");
  await page.getByRole("dialog").getByRole("button", { name: "Suspend" }).click();
  await page.getByText("Suspended", { exact: true }).waitFor();
  await fine(page, "server-organizations");

  const theirs = await hirz.open({ as: boss, ...sharp });
  await theirs.goto("/");
  await theirs.getByText("The invoice of November is open").waitFor();
  await fine(theirs, "suspended");
  await act(page, "Omar Ltd", "Open again");
  await page.getByText("Suspended", { exact: true }).waitFor({ state: "detached" });
  await theirs.reload();
  await theirs.getByRole("button", { name: "Omar Ltd" }).click();
  await theirs.getByRole("heading", { name: "Projects" }).waitFor();
}, 60_000);

test("an organisation for somebody else, and a person who is blocked", async () => {
  const page = await hirz.open({ as: runs, ...sharp });
  await page.goto("/server/organizations");
  await page.getByRole("button", { name: "New organisation" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Sand and Sea");
  await dialog.getByLabel("Email of the owner").fill("nour@example.com");
  await dialog.getByRole("button", { name: "Create" }).click();
  await dialog.getByText("/invitation#").waitFor();
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.getByText("Sand and Sea").waitFor();

  const troll = hirz.client();
  const person = await troll.signUp("Troll");
  await page.getByRole("link", { name: "People" }).click();
  await act(page, "Troll", "Block");
  await page.getByRole("dialog").getByRole("button", { name: "Block" }).click();
  await page.getByText("Blocked", { exact: true }).waitFor();
  await fine(page, "server-people");
  const out = await hirz.open({ ...sharp });
  await out.goto("/sign-in");
  await out.getByLabel("Email").fill(person.email);
  await out.getByLabel("Password", { exact: true }).fill(person.password);
  await out.getByRole("button", { name: "Sign in", exact: true }).click();
  await out.getByText("This account is blocked on this server.").waitFor();
  await page.getByRole("link", { name: "Log" }).click();
  await page.getByText("Changed what a person may do on the server").waitFor();
  await fine(page, "server-log");
}, 60_000);

test("an owner closes an organisation and opens it again", async () => {
  const boss = await owner(hirz, "Salma");
  const page = await hirz.open({ as: boss, ...sharp });
  await page.goto("/settings");
  await page.getByRole("button", { name: "Close the organisation" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("Salma Ltd");
  await dialog.getByRole("button", { name: "Close the organisation" }).click();
  await page.waitForURL("**/welcome");
  await page.getByText("will be deleted on").waitFor();
  await fine(page, "closed");
  await page.getByRole("button", { name: "Open it again" }).click();
  await page.getByRole("button", { name: "Salma Ltd" }).click();
  await page.getByRole("heading", { name: "Projects" }).waitFor();
  expect((await boss.call(organizations.session)).organization?.name).toBe("Salma Ltd");
}, 60_000);
