import { afterAll, beforeAll, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { type TestBrowser, testBrowser } from "../support/browser";
import { commandLine, until } from "../support/cli";
import { owner } from "../support/server";

let hirz: TestBrowser;
beforeAll(async () => {
  hirz = await testBrowser();
}, 240_000);
afterAll(() => hirz.stop());

test("a new person goes from sign-up to a running app in at most 8 steps", async () => {
  const cli = commandLine(hirz.webUrl);
  writeFileSync(join(cli.folder, "app.ts"), "console.log(`The app runs with ${process.env.DATABASE_URL}`);");
  const page = await hirz.open();
  const steps: string[] = [];
  /** One form, one paste or one command: what a person would count as a step. */
  const step = async <T>(name: string, work: () => Promise<T>) => {
    steps.push(name);
    return work();
  };
  await page.goto("/sign-up");
  await step("sign up", async () => {
    await page.getByLabel("Your name").fill("Nour");
    await page.getByLabel("Email").fill("nour@example.com");
    await page.getByLabel("Password").fill("a long enough password");
    await page.getByRole("button", { name: "Sign up" }).click();
  });
  await step("name the organisation", async () => {
    await page.getByRole("heading", { name: "Name your organisation" }).waitFor();
    await page.getByLabel("Name").fill("Nour Studio");
    await page.getByRole("button", { name: "Continue" }).click();
  });
  await step("make a project", async () => {
    await page.getByRole("button", { name: "New project" }).click();
    await page.getByLabel("Name").fill("Booking");
    await page.getByRole("button", { name: "Create", exact: true }).click();
  });
  await step("paste the .env file", async () => {
    await page.getByRole("button", { name: "Add secrets" }).first().click();
    await page.evaluate(() => navigator.clipboard.writeText("DATABASE_URL=postgres://easy\nAPI_KEY=abc123"));
    await page.getByLabel("Name").first().focus();
    await page.keyboard.press("Control+V");
    await page.getByRole("button", { name: "Add 2 secrets" }).click();
    await page.getByRole("rowheader", { name: "DATABASE_URL" }).waitFor();
  });
  // The commands are the ones the page gives.
  await page.getByRole("button", { name: "Connect an app" }).click();
  const shown = (await page.locator("pre").allTextContents()).join("\n");
  const command = (name: string) =>
    shown
      .split("\n")
      .find((line) => line.startsWith(`hirz ${name}`))!
      .split(" ")
      .slice(1);
  const login = await step("hirz login", async () => {
    const child = cli.start([...command("login"), "--no-browser"]);
    let text = "";
    void (async () => {
      for await (const chunk of child.stderr) text += new TextDecoder().decode(chunk);
    })();
    const address = await until(() => /https?:\/\/\S+\/device\S*/.exec(text)?.[0]);
    return { child, address };
  });
  await step("approve it in the browser", async () => {
    await page.goto(login.address);
    await page.getByRole("button", { name: "Sign it in" }).click();
    expect(await login.child.exited).toBe(0);
  });
  await step("hirz link", async () => expect((await cli.run(command("link"))).code).toBe(0));
  const answer = await step("hirz run", () => cli.run(["run", "--", process.execPath, "app.ts"]));
  expect(answer.out.trim()).toBe("The app runs with postgres://easy");
  expect(steps.length).toBeLessThanOrEqual(8);
  expect(hirz.problems.splice(0)).toEqual([]);
  await page.context().close();
}, 90_000);

test("what easy mode made is all there in advanced mode, and the other way round", async () => {
  const me = await owner(hirz, "Lina");
  const easy = await hirz.open({ as: me });
  await easy.goto("/");
  await easy.getByRole("button", { name: "New project" }).click();
  await easy.getByLabel("Name").fill("Shop");
  await easy.getByRole("button", { name: "Create", exact: true }).click();
  await easy.waitForURL("**/projects/shop");
  await me.call(contract.secrets.write, {
    project: "shop",
    body: { environment: "dev", secrets: [{ name: "KEY", value: "one" }] },
  });
  await easy.goto("/projects/shop/settings");
  await easy.getByRole("heading", { name: "General" }).waitFor();
  expect(await easy.getByLabel("Name in addresses").count()).toBe(0);
  expect(await easy.getByRole("heading", { name: "Rules for names and values" }).count()).toBe(0);

  // The same screen, the same project, one switch later.
  await easy.getByRole("button", { name: /^More options/ }).click();
  await easy.getByLabel("Name in addresses").waitFor();
  expect(await easy.getByLabel("Name in addresses").inputValue()).toBe("shop");
  await easy.getByLabel("Versions to keep").fill("7");
  await easy.getByRole("button", { name: "Save", exact: true }).first().click();
  await easy.getByText("Saved", { exact: true }).waitFor();
  await easy.goto("/projects/shop?environment=dev");
  await easy.getByRole("button", { name: "KEY", exact: true }).click();
  await easy.getByLabel("More fields").fill("team=money");
  await easy.getByRole("button", { name: "Save", exact: true }).click();
  await easy.getByText("Saved", { exact: true }).waitFor();

  // Back in easy mode: saving a form does not lose what the form does not show.
  const again = await hirz.open({ as: me });
  await again.goto("/projects/shop/settings");
  await again.getByLabel("Description").fill("The shop");
  await again.getByRole("button", { name: "Save", exact: true }).first().click();
  await again.getByText("Saved", { exact: true }).waitFor();
  expect(await me.call(contract.projects.get, { project: "shop" })).toMatchObject({
    description: "The shop",
    keepVersions: 7,
    slug: "shop",
  });
  await again.goto("/projects/shop?environment=dev");
  await again.getByRole("button", { name: "KEY", exact: true }).click();
  // In use, so it is shown in easy mode too.
  expect(await again.getByLabel("More fields").inputValue()).toBe("team=money");
  await again.context().close();
  await easy.context().close();
  expect(hirz.problems.splice(0)).toEqual([]);
}, 90_000);
