import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { contract } from "@hirz/contracts";
import type { Page } from "playwright-core";
import { accessibilityProblems, type TestBrowser, testBrowser } from "../support/browser";
import { directory } from "../support/emulators";
import { join, owner } from "../support/server";

let hirz: TestBrowser;
let people: Awaited<ReturnType<typeof directory>>;
let me: Awaited<ReturnType<typeof owner>>;
beforeAll(async () => {
  [hirz, people] = await Promise.all([
    testBrowser({ HIRZ_ALLOW_PRIVATE_TARGETS: "true", HIRZ_OWN_DOMAINS: "corp.example" }),
    directory(),
  ]);
  me = await owner(hirz, "Lina");
  await me.call(contract.projects.create, { body: { name: "Shop" } });
}, 240_000);
afterAll(async () => {
  await hirz.stop();
  await people.stop();
});
const pictures = process.env.PICTURES;
/** Nothing went wrong on the page, and what is open can be used by everybody. */
async function fine(page: Page, name: string) {
  await page.waitForTimeout(200);
  if (pictures) {
    mkdirSync(pictures, { recursive: true });
    await page.screenshot({ path: `${pictures}/${name}.png` });
  }
  expect([name, await accessibilityProblems(page)]).toEqual([name, []]);
  expect(hirz.problems.splice(0)).toEqual([]);
}
const pick = async (page: Page, label: string, option: string | RegExp) => {
  await page.getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: option }).first().click();
};

test("a change to a protected place waits, is approved by somebody else, and is live", async () => {
  const omar = await join(hirz, me, "Omar");
  const group = await me.call(contract.groups.create, { body: { name: "Checkout team" } });
  await me.call(contract.groups.add, { group: group.id, body: { kind: "user", id: omar.person.id } });
  await me.call(contract.projects.grant, {
    project: "shop",
    body: { principal: { kind: "group", id: group.id }, role: "developer" },
  });
  const page = await hirz.open({ as: me, advanced: true });
  await page.goto("/projects/shop/access?view=policies");
  await page.getByRole("button", { name: "New policy" }).first().click();
  await pick(page, "Who may approve", "Checkout team");
  await page.getByRole("button", { name: "Take Checkout team off" }).waitFor();
  await fine(page, "dialog-policy");
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByRole("button", { name: "Two pairs of eyes", exact: true }).waitFor();
  await page.goto("/projects/shop?environment=prod");
  await page.getByRole("button", { name: "Add secrets" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").first().fill("CHECKOUT_V2");
  await dialog.getByLabel("Value").first().fill("on");
  await dialog.getByRole("button", { name: "Add 1 secret" }).click();
  await page.getByText("Sent for approval").waitFor();
  await page.goto("/requests");
  await page.getByRole("link", { name: "Change" }).first().click();
  await page.getByText("By you").waitFor();
  expect(await page.getByRole("button", { name: "Approve" }).count()).toBe(0);
  const place = page.url();

  const other = await hirz.open({ as: omar });
  await other.goto(place);
  await other.getByRole("button", { name: "Show values" }).click();
  await other.getByText("+ on").waitFor();
  await other.getByRole("button", { name: "Approve" }).click();
  await other.getByLabel("Comment").fill("Looks right");
  await fine(other, "dialog-approve");
  await other.getByRole("dialog").getByRole("button", { name: "Approve" }).click();
  await other.getByText("Looks right").waitFor();
  await other.getByText("Done", { exact: true }).waitFor();
  const { items } = await me.call(contract.secrets.list, {
    project: "shop",
    query: { environment: "prod", reveal: true },
  });
  expect(items.map((i) => `${i.name}=${i.value}`)).toEqual(["CHECKOUT_V2=on"]);
  await page.context().close();
  await other.context().close();
}, 90_000);

test("somebody asks for access, gets it for a while, and may read from then on", async () => {
  await me.call(contract.policies.create, {
    project: "shop",
    body: { kind: "access", name: "Ask first", environments: ["dev"], steps: [{ approvers: [], needed: 1 }] } as never,
  });
  const rana = await join(hirz, me, "Rana");
  await me.call(contract.projects.grant, {
    project: "shop",
    body: { principal: { kind: "user", id: rana.person.id }, role: "names-only" },
  });
  await me.call(contract.secrets.write, {
    project: "shop",
    body: { environment: "dev", secrets: [{ name: "KEY", value: "open sesame" }] },
  });
  const value = async () =>
    (await rana.call(contract.secrets.list, { project: "shop", query: { environment: "dev", reveal: true } })).items[0]!
      .value;
  expect(await value()).toBeNull();
  const page = await hirz.open({ as: rana, advanced: true });
  await page.goto("/requests");
  await page.getByRole("button", { name: "Ask for access" }).first().click();
  await pick(page, "Project", "Shop");
  await pick(page, "Environment", "Development");
  await page.getByLabel("Reason").fill("The shop is slow");
  await fine(page, "dialog-ask");
  await page.getByRole("button", { name: "Send" }).click();
  await page.waitForURL("**/requests/shop/**");
  const request = page.url().split("/").at(-1)!;
  expect(request.length).toBe(36);
  await me.call(contract.requests.review, { project: "shop", request, body: { decision: "approve" } } as never);
  await page.reload();
  await page.getByText("Approved", { exact: true }).first().waitFor();
  expect(await value()).toBe("open sesame");
  await page.context().close();
}, 90_000);

test("a machine is made, learns to sign in, and gets a client secret that works", async () => {
  const page = await hirz.open({ as: me, advanced: true });
  await page.goto("/machines");
  await page.getByRole("button", { name: "New machine" }).click();
  await page.getByLabel("Name").fill("Deploy pipeline");
  await fine(page, "dialog-machine");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.waitForURL("**/machines/*-*");
  await page.getByRole("button", { name: "Add a way to sign in" }).first().click();
  await pick(page, "How it signs in", /OpenID/);
  await page.getByLabel("Issuer").fill("https://token.actions.githubusercontent.com");
  await page.getByLabel("Audience").fill("https://hirz.example.com");
  await page.getByLabel("Subjects").fill("repo:acme/shop:*");
  await page.getByLabel("Other claims").fill("environment = production, staging");
  await fine(page, "dialog-method");
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Add a way to sign in" }).first().click();
  await pick(page, "How it signs in", "Id and secret");
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByRole("button", { name: "New client secret" }).click();
  await fine(page, "dialog-client-secret");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.getByText("The client secret is ready").waitFor();
  const shown = await page.getByRole("dialog").innerText();
  const clientSecret = /hzs_\S+/.exec(shown)![0];
  const clientId = /HIRZ_CLIENT_ID=(\S+)/.exec(shown)![1]!;
  const [machine] = (await me.call(contract.machines.list, {})).items;
  const { signIn } = await me.call(contract.machines.get, { machine: machine!.id });
  expect(signIn.find((m) => m.kind === "oidc")!.settings).toMatchObject({
    subjects: ["repo:acme/shop:*"],
    claims: { environment: ["production", "staging"] },
  });
  const { token } = await hirz
    .client()
    .call(contract.machines.signIn, { body: { method: "universal", clientId, clientSecret } });
  expect(token).toStartWith("hzm_");
  await page.context().close();
}, 90_000);

test("a company connects its directory, asks for it, and its people come in with their work password", async () => {
  const page = await hirz.open({ as: me });
  await page.goto("/settings?view=signIn");
  await page.getByRole("button", { name: "Connect a provider" }).click();
  await pick(page, "Kind", "LDAP");
  const { url, bindDn, bindPassword } = people.settings;
  await page.getByLabel("Name", { exact: true }).fill("Company directory");
  await page.getByLabel("Address").fill(url);
  await page.getByLabel("Account that searches").fill(bindDn);
  await page.getByLabel("Its password").fill(bindPassword);
  await page.getByLabel("Where to search", { exact: true }).fill("ou=users,dc=example,dc=org");
  await fine(page, "dialog-ldap");
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByText("Company directory").waitFor();
  await page.getByLabel("Domain").fill("corp.example");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.getByRole("button", { name: "Check now" }).click();
  await page.getByText("Verified", { exact: true }).waitFor();
  await page.getByRole("switch", { name: "Single sign-on only" }).click();
  await fine(page, "dialog-enforce");
  await page.getByRole("button", { name: "Turn on" }).last().click();
  await page.getByText("Recovery codes", { exact: true }).waitFor();
  await fine(page, "dialog-codes");

  const guest = await hirz.open();
  await guest.goto("/sign-in");
  await guest.getByLabel("Email").fill("sami@corp.example");
  await guest.getByLabel("Password").fill("whatever it was");
  await guest.getByRole("button", { name: "Sign in", exact: true }).click();
  await guest.getByRole("heading", { name: "Sign in with your organisation" }).waitFor();
  await guest.getByRole("button", { name: "Continue" }).click();
  await guest.getByRole("button", { name: "Continue with Company directory" }).click();
  await guest.waitForURL("**/sign-in/directory?**");
  await guest.getByLabel("Name").fill("sami");
  await guest.getByLabel("Password").fill("wrong");
  await guest.getByRole("button", { name: "Sign in" }).click();
  await guest.getByRole("alert").waitFor();
  await guest.getByLabel("Password").fill("sami-password-1");
  await guest.getByRole("button", { name: "Sign in" }).click();
  await guest.getByRole("button", { name: "Not now" }).click();
  await guest.getByRole("heading", { name: "Projects" }).waitFor();
  await fine(guest, "after-directory");
  const { items } = await me.call(contract.organizations.members, { query: { search: "sami" } });
  expect(items.map((m) => m.email)).toEqual(["sami@corp.example"]);
  await page.context().close();
  await guest.context().close();
}, 120_000);

test("what the server refuses in a form is shown at the field, and a kept secret stays", async () => {
  const page = await hirz.open({ as: me, language: "ar" });
  await page.goto("/audit?view=streams");
  const { id } = await me.call(contract.audit.createStream, {
    body: { kind: "splunk", name: "Watch", settings: { url: "https://splunk.example:8088", token: "keep me" } },
  });
  await page.reload();
  await page.getByRole("button", { name: "تعديل" }).click();
  await page.getByLabel("العنوان").fill("https://other.example:8088");
  await page.getByRole("button", { name: "حفظ" }).click();
  // The secret was made for the old address, so it is not sent to the new one.
  await page.getByText("تغيّر العنوان، فاكتبه من جديد.").waitFor();
  await page.getByLabel("العنوان").fill("not an address");
  await page.getByLabel("الرمز").fill("the new one");
  await page.getByRole("button", { name: "حفظ" }).click();
  await page.getByText("هذه القيمة غير صالحة.").waitFor();
  await fine(page, "dialog-stream-ar");
  await page.getByLabel("العنوان").fill("https://other.example:8088");
  await page.getByRole("button", { name: "حفظ" }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  const [stream] = (await me.call(contract.audit.streams)).items;
  expect(stream).toMatchObject({ id, hasSecret: true, settings: { url: "https://other.example:8088" } });
  await page.context().close();
}, 60_000);
