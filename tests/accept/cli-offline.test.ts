import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { signedIn } from "../support/cli";
import { owner, testServer } from "../support/server";

const print = ["--", process.execPath, "-e", "console.log(process.env.API_KEY)"];

test("the last values are used while the server is down, for a limited time, and only with the token", async () => {
  const server = await testServer();
  const boss = await owner(server);
  const cli = await signedIn(server, boss);
  await cli.json(["set", "API_KEY=planted-canary"]);
  expect((await cli.run(["run", ...print])).out.trim()).toBe("planted-canary");

  const cache = join(cli.folder, ".cache/hirz");
  const [name] = readdirSync(cache);
  const file = join(cache, name!);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readFileSync(file).includes("planted-canary")).toBe(false);

  const second = await signedIn(server, boss, "Second");
  await second.json(["set", "API_KEY=other"]);
  await second.run(["run", ...print]);
  await server.stop();

  const offline = await cli.run(["run", ...print]);
  expect(offline.out.trim()).toBe("planted-canary");
  expect(offline.problems).toContain("cannot be reached");
  // Another token does not open what this one kept.
  expect((await cli.run(["run", ...print], "", { HIRZ_TOKEN: "hzp_other" })).code).toBe(7);
  expect((await cli.run(["run", "--offline-hours", "0", ...print])).code).toBe(7);
  // Older than the limit: refused, and gone for good.
  await Bun.sleep(400);
  const late = await cli.run(["run", "--offline-hours", "0.0001", ...print]);
  expect(late).toMatchObject({ code: 7, out: "" });
  expect((await cli.run(["run", ...print])).code).toBe(7);
}, 40_000);

test("taking the token away also ends the kept values", async () => {
  const server = await testServer();
  const boss = await owner(server);
  const cli = await signedIn(server, boss);
  await cli.json(["set", "API_KEY=kept"]);
  await cli.run(["run", ...print]);
  expect(readdirSync(join(cli.folder, ".cache/hirz"))).toHaveLength(1);
  const { items } = await boss.call(contract.tokens.list);
  await boss.call(contract.tokens.revoke, { token: items[0]!.id });
  expect((await cli.run(["run", ...print])).code).toBe(3);
  expect(readdirSync(join(cli.folder, ".cache/hirz"))).toHaveLength(0);
  await server.stop();
}, 40_000);
