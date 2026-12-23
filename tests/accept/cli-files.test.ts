import { beforeAll, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type CommandLine, signedIn, until } from "../support/cli";
import { owner, type TestServer, testServer } from "../support/server";

let server: TestServer;
let cli: CommandLine;
const bun = process.execPath;
const bytes = randomBytes(4000);
/** Where the files are held, so a test sees what is left. */
let held: string;
beforeAll(async () => {
  server = await testServer();
  cli = await signedIn(server, await owner(server));
  held = join(cli.folder, "runtime");
  mkdirSync(held);
  cli.env.XDG_RUNTIME_DIR = held;
  writeFileSync(join(cli.folder, "upload.jks"), bytes);
  await cli.json(["set", "ANDROID_KEYSTORE", "--file", "upload.jks"]);
  await cli.json(["set", "PASSWORD=open sesame"]);
}, 60_000);

const look = `
  const { readFileSync, statSync } = require("node:fs"), { dirname } = require("node:path");
  const path = process.env.ANDROID_KEYSTORE;
  console.log(JSON.stringify({ path, data: readFileSync(path).toString("base64"),
    mode: statSync(path).mode & 0o777, folder: statSync(dirname(path)).mode & 0o777 }));`;

test("a program gets the path of a file that only this person can read, and it is gone afterwards", async () => {
  const { out, code } = await cli.run(["run", "--", bun, "-e", look]);
  const seen = JSON.parse(out);
  expect(code).toBe(0);
  expect(seen).toMatchObject({ data: bytes.toString("base64"), mode: 0o600, folder: 0o700 });
  expect(seen.path).toStartWith(held);
  expect(seen.path).toEndWith("/upload.jks");
  expect(readdirSync(held)).toEqual([]);
  // The number of the program and the end of the file have nothing to do with each other.
  expect((await cli.run(["run", "--", bun, "-e", "process.exit(9)"])).code).toBe(9);
  expect((await cli.run(["run", "--", "no-such-program"])).code).toBe(127);
  expect(readdirSync(held)).toEqual([]);
});

test("a stopped program leaves nothing, and what a killed one left goes the next time", async () => {
  const wait = ["run", "--", bun, "-e", "setInterval(() => {}, 1000)"];
  const stopped = cli.start(wait);
  await until(() => readdirSync(held).length === 1);
  stopped.kill("SIGTERM");
  expect(await stopped.exited).toBe(143);
  expect(readdirSync(held)).toEqual([]);

  const killed = cli.start(wait);
  await until(() => readdirSync(held).length === 1);
  const [left] = readdirSync(held);
  killed.kill("SIGKILL");
  await killed.exited;
  // Another program that still runs keeps its own.
  const other = cli.start(wait);
  await until(() => !readdirSync(held).includes(left!) && readdirSync(held).length === 1);
  const [mine] = readdirSync(held);
  await cli.run(["run", "--", "true"]);
  expect(readdirSync(held)).toEqual([mine!]);
  other.kill("SIGTERM");
  await other.exited;
}, 30_000);

test("reading one gives the file back, whole", async () => {
  await cli.json(["get", "ANDROID_KEYSTORE", "--out", "again.jks"]);
  const again = join(cli.folder, "again.jks");
  expect(readFileSync(again).equals(bytes)).toBe(true);
  expect(statSync(again).mode & 0o777).toBe(0o600);
  const piped = cli.start(["get", "ANDROID_KEYSTORE", "--reveal"]);
  expect(Buffer.from(await new Response(piped.stdout).arrayBuffer()).equals(bytes)).toBe(true);
  // Text goes into a file as well.
  await cli.json(["get", "PASSWORD", "--out", "password.txt"]);
  expect(readFileSync(join(cli.folder, "password.txt"), "utf8")).toBe("open sesame");
  const { out } = await cli.run(["list", "--reveal"]);
  expect(out).toContain("file upload.jks");
  expect(out).not.toContain(bytes.toString("base64").slice(0, 40));
});

test("a file that is empty, too large or not there is refused with words about it", async () => {
  writeFileSync(join(cli.folder, "empty"), "");
  writeFileSync(join(cli.folder, "large"), Buffer.alloc(750_001));
  writeFileSync(join(cli.folder, "largest"), Buffer.alloc(750_000, 1));
  for (const [file, words] of [
    ["empty", "is empty"],
    ["large", "larger than 750 kilobytes"],
    ["none", "cannot be read"],
  ] as const) {
    const { code, problems } = await cli.run(["set", "X", "--file", file]);
    expect([code, problems.includes(words)]).toEqual([2, true]);
  }
  await cli.json(["set", "LARGEST", "--file", "largest"]);
  expect((await cli.run(["set", "A", "B", "--file", "upload.jks"])).code).toBe(2);
});

test("while the server is down the files come from what was kept, which is encrypted", async () => {
  await cli.run(["run", "--", "true"]);
  const cache = join(cli.folder, ".cache/hirz");
  for (const name of readdirSync(cache))
    expect(readFileSync(join(cache, name)).includes(bytes.toString("base64").slice(0, 40))).toBe(false);
  await server.stop();
  const { out, problems } = await cli.run(["run", "--", bun, "-e", look]);
  expect(problems).toContain("cannot be reached");
  expect(JSON.parse(out)).toMatchObject({ data: bytes.toString("base64") });
  expect(readdirSync(held)).toEqual([]);
}, 40_000);
