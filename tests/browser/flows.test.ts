import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { type TestBrowser, testBrowser } from "../support/browser";
import { owner } from "../support/server";

let hirz: TestBrowser;
beforeAll(async () => {
  hirz = await testBrowser();
}, 240_000);
afterAll(() => hirz.stop());
const noProblems = () => expect(hirz.problems.splice(0)).toEqual([]);

test("a new person signs up, names an organisation, makes a project and pastes an .env file", async () => {
  const page = await hirz.open();
  await page.goto("/");
  await page.getByRole("link", { name: "Sign up" }).click();
  await page.getByLabel("Your name").fill("Nour");
  await page.getByLabel("Email").fill("nour@example.com");
  await page.getByLabel("Password").fill("a long enough password");
  await page.getByRole("button", { name: "Sign up" }).click();
  await page.getByRole("heading", { name: "Name your organisation" }).waitFor();
  await page.getByLabel("Name").fill("Nour Studio");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Name").fill("Booking");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.waitForURL("**/projects/booking");
  await page.getByRole("button", { name: "Add secrets" }).first().click();
  await page.evaluate(() =>
    navigator.clipboard.writeText("# db\nDATABASE_URL='postgres://x y'\nAPI_KEY=abc123\nMULTI=\"a\\nb\"\n"),
  );
  // The page behind has a box to find something by name.
  await page.getByRole("dialog").getByLabel("Name", { exact: true }).first().focus();
  await page.keyboard.press("Control+V");
  await page.getByRole("button", { name: "Add 3 secrets" }).click();
  await page.getByRole("rowheader", { name: "DATABASE_URL" }).waitFor();
  await page.getByRole("tab", { name: "Production" }).click();
  await page.getByRole("button", { name: "Show DATABASE_URL" }).click();
  await page.getByText("postgres://x y").waitFor();
  noProblems();
  await page.context().close();
}, 60_000);

test("a value is changed, saved with a message, seen in the history and rolled back", async () => {
  const me = await owner(hirz, "Lina");
  await me.call(contract.projects.create, { body: { name: "Shop" } });
  await me.call(contract.secrets.write, {
    project: "shop",
    body: {
      environment: "dev",
      path: "/",
      secrets: [
        { name: "KEY", value: "first" },
        { name: "GONE", value: "x" },
      ],
    },
  });
  const page = await hirz.open({ as: me });
  await page.goto("/projects/shop?environment=dev");
  const row = (name: string) => page.getByRole("row").filter({ hasText: name });
  await row("KEY").getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Edit the value" }).click();
  await page.getByLabel("Value of KEY", { exact: true }).fill("second");
  await row("GONE").getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByLabel("What changed, in a few words").fill("New key");
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByText("Saved", { exact: true }).waitFor();
  expect(
    (
      await me.call(contract.secrets.list, {
        project: "shop",
        query: { environment: "dev", reveal: true },
      })
    ).items.map((i) => `${i.name}=${i.value}`),
  ).toEqual(["KEY=second"]);
  await page.getByRole("link", { name: "History" }).click();
  await page.getByRole("button", { name: "No message" }).last().click();
  await page.getByRole("button", { name: "Go back to this point" }).click();
  await page.getByRole("button", { name: "Go back", exact: true }).click();
  await page.getByText("The environment is back at that point").waitFor();
  expect(
    (
      await me.call(contract.secrets.list, {
        project: "shop",
        query: { environment: "dev", reveal: true },
      })
    ).items.map((i) => `${i.name}=${i.value}`),
  ).toEqual(["GONE=x", "KEY=first"]);
  noProblems();
  await page.context().close();
}, 60_000);

test("5,000 names by 5 environments scroll without a dropped interaction, and no value is loaded", async () => {
  const me = await owner(hirz, "Big");
  await me.call(contract.projects.create, { body: { name: "Big" } });
  for (const name of ["qa", "demo"])
    await me.call(contract.projects.createEnvironment, { project: "big", body: { name } });
  for (const environment of ["dev", "staging", "prod", "qa", "demo"]) {
    for (let i = 0; i < 5000; i += 1000) {
      await me.call(contract.secrets.write, {
        project: "big",
        body: {
          environment,
          path: "/",
          secrets: Array.from({ length: 1000 }, (_, n) => ({
            name: `KEY_${String(i + n).padStart(4, "0")}`,
            value: `canary-value-${environment}`,
          })),
        },
      });
    }
  }
  const page = await hirz.open({ as: me });
  let seen = "";
  page.on("response", async (response) => {
    if (response.url().includes("/v1/")) seen += await response.text().catch(() => "");
  });
  await page.goto("/projects/big");
  await page.getByText("5,000 secrets").waitFor();
  const table = page.getByRole("table");
  expect(await table.getByRole("row").count()).toBeLessThan(60);
  // Long tasks are what a person feels as a stutter.
  await page.evaluate(() => {
    const store = window as unknown as { slow: number[] };
    store.slow = [];
    new PerformanceObserver((list) => store.slow.push(...list.getEntries().map((e) => e.duration))).observe({
      entryTypes: ["longtask"],
    });
  });
  await table.hover();
  for (let i = 0; i < 60; i++) {
    await page.mouse.wheel(0, 3500);
    await page.waitForTimeout(50);
  }
  await table.getByRole("rowheader", { name: "KEY_4999" }).waitFor();
  const slow = await page.evaluate(() => (window as unknown as { slow: number[] }).slow);
  expect(slow.filter((ms) => ms > 200)).toEqual([]);
  expect(seen).not.toContain("canary-value");
  noProblems();
  await page.context().close();
}, 120_000);

test("every page in the menu is reached by keyboard alone", async () => {
  const me = await owner(hirz, "Keys");
  await me.call(contract.projects.create, { body: { name: "Quick" } });
  const page = await hirz.open({ as: me });
  await page.goto("/");
  await page.getByRole("link", { name: "Quick" }).waitFor();
  const go = async (words: string, url: string) => {
    await page.keyboard.press("Control+K");
    // A person types once the cursor is there. On a busy computer the field is seen a moment before.
    await page.getByRole("combobox", { name: "Find anything" }).and(page.locator(":focus")).waitFor();
    await page.keyboard.type(words);
    // They press Enter on what they see, and the pages of a project come with the project.
    await page
      .getByRole("option", { selected: true })
      .or(page.locator("[role=option][data-highlighted]"))
      .first()
      .waitFor();
    await page.keyboard.press("Enter");
    await page.waitForURL(`**${url}`);
    await page.getByRole("dialog").waitFor({ state: "hidden" });
  };
  await go("people", "/people");
  await go("links", "/shares");
  await go("audit", "/audit");
  await go("settings", "/settings");
  await go("your account", "/account");
  await go("quick", "/projects/quick");
  await go("history", "/projects/quick/history");
  await go("access", "/projects/quick/access");
  noProblems();
  await page.context().close();
}, 60_000);

test("the note about the last thing does not lie over the button of the next one", async () => {
  const me = await owner(hirz, "Notes");
  await me.call(contract.projects.create, { body: { name: "Shop" } });
  // On a low screen every form reaches the bottom.
  const page = await hirz.open({ as: me, viewport: { width: 1280, height: 320 } });
  await page.goto("/projects/shop");
  const add = page.getByRole("button", { name: "Add secrets" }).first();
  await add.click();
  await page.getByRole("dialog").getByLabel("Name", { exact: true }).first().fill("KEY");
  await page.getByRole("dialog").getByLabel("Value").first().fill("one");
  await page.getByRole("button", { name: "Add 1 secret" }).click();
  const note = page.getByText("1 secret saved");
  await note.waitFor();
  await add.click();
  for (const name of ["Add", "Cancel"]) {
    const button = page.getByRole("dialog").getByRole("button", { name, exact: true });
    await button.waitFor();
    await page.waitForTimeout(300);
    expect(
      await button.evaluate((one) => {
        const { x, y, width, height } = one.getBoundingClientRect();
        return one.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      }),
    ).toBe(true);
  }
  expect(await note.isVisible()).toBe(true);
  noProblems();
  await page.context().close();
}, 60_000);

test("a shared secret travels by link: the server never has the key, and the second visitor finds nothing", async () => {
  const me = await owner(hirz, "Share");
  const page = await hirz.open({ as: me });
  const sent: string[] = [];
  page.on("request", (request) => sent.push(`${request.url()} ${request.postData() ?? ""}`));
  await page.goto("/shares");
  await page.getByRole("button", { name: "Share a secret" }).click();
  await page.getByLabel("What to share").fill("canary-shared");
  await page.getByRole("button", { name: "Make the link" }).click();
  const link = (await page.locator("pre").textContent())!;
  expect(link).toContain("#");
  expect(sent.join()).not.toContain("canary-shared");
  expect(sent.join()).not.toContain(link.split("#")[1]!);
  const guest = await hirz.open();
  await guest.goto(link);
  await guest.getByRole("button", { name: "Open", exact: true }).click();
  await guest.getByText("canary-shared").waitFor();
  const second = await hirz.open();
  await second.goto(link);
  await second.getByRole("heading", { name: "This link has ended" }).waitFor();
  noProblems();
}, 60_000);

test("a refused, an empty and a failed screen each say what they are", async () => {
  const me = await owner(hirz, "States");
  const page = await hirz.open({ as: me });
  await page.goto("/projects/nothing");
  await page.getByText(/not found|does not exist|cannot see/i).waitFor();
  await page.goto("/");
  await page.getByText("Make your first project").waitFor();
  await page.route("**/v1/audit**", (route) =>
    route.fulfill({
      status: 500,
      json: {
        error: { code: "failed", message: "Something went wrong on our side.", requestId: "r" },
      },
    }),
  );
  await page.goto("/audit");
  await page.getByRole("alert").getByRole("button", { name: "Try again" }).waitFor({ timeout: 15_000 });
  await page.context().close();
  hirz.problems.splice(0);
}, 60_000);

test("an invited person opens the link, signs up and lands in the organisation", async () => {
  const me = await owner(hirz, "Host");
  const { link } = await me.call(contract.organizations.invite, { body: { email: "rana@example.com" } });
  const page = await hirz.open();
  await page.goto(new URL(link).pathname + new URL(link).hash);
  await page.getByRole("link", { name: "Sign up" }).click();
  await page.getByLabel("Your name").fill("Rana");
  await page.getByLabel("Email").fill("rana@example.com");
  await page.getByLabel("Password").fill("a long enough password");
  await page.getByRole("button", { name: "Sign up" }).click();
  await page.getByRole("button", { name: "Join" }).click();
  await page.getByRole("heading", { name: "Welcome to Hirz" }).waitFor();
  await page.getByRole("button", { name: "Not now" }).click();
  await page.getByRole("heading", { name: "Projects" }).waitFor();
  await page.getByText("Host Ltd").first().waitFor();
  noProblems();
  await page.context().close();
}, 60_000);

test("a person signs a command line in after signing in, and connects an agent", async () => {
  const me = await owner(hirz, "Connector");
  const started = await hirz.client().call(contract.devices.start, {
    body: { name: "sami on laptop", proof: new Bun.CryptoHasher("sha256").update("own").digest("hex") },
  });
  const page = await hirz.open();
  await page.goto(`/device?code=${started.code}`);
  await page.getByLabel("Email").fill(me.person.email);
  await page.getByLabel("Password").fill(me.person.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByText("sami on laptop asks to work as you").waitFor();
  await page.getByRole("button", { name: "Sign it in" }).click();
  await page.getByText("Go back to your terminal").waitFor();
  const answer = await hirz.client().call(contract.devices.claim, { device: started.id, body: { secret: "own" } });
  expect(answer.token).toStartWith("hzp_");

  const { client_id } = await (
    await me.fetch("/oauth/register", {
      method: "POST",
      body: { client_name: "Editor", redirect_uris: ["http://127.0.0.1/back"] },
    })
  ).json();
  const back = Bun.serve({ port: 0, fetch: () => new Response("Back in the program") });
  const redirect_uri = `http://127.0.0.1:${back.port}/back`;
  const challenge = { code_challenge: "a".repeat(43), code_challenge_method: "S256" };
  await page.goto(
    `/connect?${new URLSearchParams({ client_id, redirect_uri, response_type: "code", state: "s1", ...challenge })}`,
  );
  await page.getByRole("heading", { name: "Editor wants to work in your name" }).waitFor();
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await page.getByText("Back in the program").waitFor();
  expect(new URL(page.url()).searchParams.get("state")).toBe("s1");
  expect(new URL(page.url()).searchParams.get("code")).toStartWith("hzc_");
  await back.stop(true);
  noProblems();
  await page.context().close();
}, 60_000);
