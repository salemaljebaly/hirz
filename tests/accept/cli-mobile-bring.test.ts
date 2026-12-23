import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { $ } from "bun";
import { takesDefines } from "../../apps/cli/src/mobile/flutter";
import { type CommandLine, signedIn } from "../support/cli";
import { network } from "../support/clouds";
import { matchRepository } from "../support/match";
import { mobileFiles } from "../support/mobile";
import { owner, type TestServer, testServer } from "../support/server";
import { appleStandIn } from "../support/services/app-store-connect";

const team = "AB12CD34EF";
const shop = "com.harborcoffee.shop";
const bun = process.execPath;
let server: TestServer;
let cli: CommandLine;
let files: Awaited<ReturnType<typeof mobileFiles>>;
let apple: Awaited<ReturnType<typeof appleStandIn>>;
const put = (path: string, content: string | Buffer) => {
  const whole = join(cli.folder, path);
  mkdirSync(dirname(whole), { recursive: true });
  writeFileSync(whole, content);
  return path;
};
const bytesOf = ({ data }: { data: string }) => Buffer.from(data, "base64");
beforeAll(async () => {
  files = await mobileFiles();
  apple = await appleStandIn(files, team);
  server = await testServer({}, { send: network({ "api.appstoreconnect.apple.com": apple.route }) });
  cli = await signedIn(server, await owner(server));
}, 60_000);
afterAll(async () => {
  await server.stop();
  await files.remove();
});

test("the key in the .env of fastlane is enough to see what Apple has, and nothing is made without --yes", async () => {
  const key = bytesOf(apple.key).toString().trim();
  const lines = [
    `APP_STORE_CONNECT_API_KEY_KEY_ID=${apple.keyId}`,
    `APP_STORE_CONNECT_API_KEY_ISSUER_ID="${apple.issuer}"`,
    `APP_STORE_CONNECT_API_KEY_KEY="${key.replaceAll("\n", "\\n")}"`,
    "SLACK_URL=https://hooks.example.com/not-for-hirz",
  ];
  put("ios/fastlane/.env", lines.join("\n"));
  const added = await cli.run(["mobile", "add", "ios/fastlane/.env", "--path", "/apple"]);
  expect(added).toMatchObject({ code: 0, problems: "" });
  expect(added.out).toContain(apple.keyId);
  expect((await cli.json(["list", "--path", "/apple"])).map(({ name }: { name: string }) => name).sort()).toEqual([
    "APP_STORE_CONNECT_ISSUER_ID",
    "APP_STORE_CONNECT_KEY",
    "APP_STORE_CONNECT_KEY_ID",
  ]);

  apple.app(shop);
  const run = (...more: string[]) => cli.run(["mobile", "apple", "--path", "/apple", ...more]);
  const none = await run();
  expect([none.code, none.out]).toEqual([1, expect.stringContaining(`The team has: ${shop}`)]);
  const seen = await run("--app", shop);
  expect(seen.code).toBe(0);
  expect(seen.out).toContain(`+ profile ${shop}: make a new one at Apple, because there is none here`);
  expect(seen.out).toContain("Nothing changed yet, here or at Apple. Add --yes to do it.");
  expect(apple.writes()).toEqual([]);
  const made = await run("--app", shop, "--yes");
  expect([made.code, made.out]).toEqual([0, expect.stringContaining("Saved in dev/apple.")]);
  expect((await run()).out).toContain("There is nothing to do.");
  expect((await cli.run(["mobile", "--path", "/apple"])).code).toBe(0);
  // The team has a certificate now. In another folder nobody has its key, so one more has to be meant.
  await cli.run(["mobile", "add", "ios/fastlane/.env", "--path", "/second"]);
  const second = (...more: string[]) =>
    cli.run(["mobile", "apple", "--path", "/second", "--app", shop, "--yes", ...more]);
  const unsure = await second();
  expect([unsure.code, unsure.out]).toEqual([1, expect.stringContaining("add --new-certificate")]);
  expect(apple.there.certificates).toHaveLength(1);
  expect((await second("--new-certificate")).code).toBe(0);
  expect((await run("--device", "no-number")).code).toBe(2);
  expect((await run("--kind", "other")).code).toBe(2);
}, 60_000);

test("a repository of fastlane match moves here with one command, and only what still signs", async () => {
  const [old, now] = [await files.certificate(team, 300, "x"), await files.certificate(team, 200, "x")];
  const profiles = {
    "appstore/AppStore_com.harborcoffee.shop": await files.profile(shop, team, 100, now),
    "appstore/AppStore_com.harborcoffee.driver": await files.profile("com.harborcoffee.driver", team, 100, now),
    "appstore/AppStore_com.harborcoffee.old": await files.profile("com.harborcoffee.old", team, 100, old),
    "appstore/AppStore_com.harborcoffee.shop_tvos": await files.profile(shop, team, 150, now),
    "adhoc/AdHoc_com.harborcoffee.shop": await files.profile(shop, team, 100, now, 2),
  };
  const repository = join(cli.folder, "match");
  const address = await matchRepository(repository, "match password", { OLD1: old, NEW2: now }, profiles);
  const run = (more: string[], input = "match password\n") =>
    cli.run(["mobile", "match", "--path", "/match", ...more], input);
  const looked = await run([address, "--branch", "team", "--password-stdin"]);
  expect(looked).toMatchObject({ code: 0, problems: "" });
  expect(looked.out).toContain(`+ profile ${shop}, good until`);
  expect(looked.out).toContain("left out com.harborcoffee.old");
  expect(looked.out).toContain("Nothing changed yet. Add --yes to do it.");
  const wrong = await run([address, "--password-stdin"], "wrong");
  expect([wrong.code, wrong.problems]).toEqual([1, expect.stringContaining("The password does not open")]);
  const none = await run([repository]);
  expect([none.code, none.problems]).toEqual([1, expect.stringContaining("MATCH_PASSWORD")]);
  expect((await run([join(cli.folder, "nowhere"), "--password-stdin"])).problems).toContain("Git could not get");

  expect((await run(["match", "--yes", "--password-stdin", "--app", shop])).code).toBe(0);
  const shown = await cli.json(["mobile", "--path", "/match"]);
  expect(shown.ios).toMatchObject({ certificate: { sha256: now.fingerprint }, problems: [] });
  expect(shown.ios.profiles.map((one: { profile: { app: string } }) => one.profile.app)).toEqual([shop]);
  const adhoc = await run(["match", "--kind", "ad-hoc", "--password-stdin", "--json"]);
  expect(JSON.parse(adhoc.out)).toMatchObject({ applied: false, profiles: [{ app: shop }] });
  expect((await run(["match", "--kind", "development", "--password-stdin"])).problems).toContain("no development");
}, 90_000);

test("the values that a Flutter app may show go into it, and nothing that signs it", async () => {
  await cli.run([
    "set",
    "API_BASE_URL=https://api.example.com/?a=1&b='2'",
    "FLAVOR=staging",
    "DB_PASSWORD=private-one",
  ]);
  const more = await cli.run(["mobile", "define", "API_BASE_URL", "FLAVOR"]);
  expect([more.code, more.out]).toEqual([0, expect.stringContaining("Everybody who has the app can read")]);
  expect(JSON.parse(readFileSync(join(cli.folder, ".hirz.json"), "utf8")).define).toEqual(["API_BASE_URL", "FLAVOR"]);
  // Changing the environment of the folder keeps them.
  await cli.run(["link", "shop", "--environment", "dev"]);

  // A `flutter` that says what it was given.
  const script = `#!${bun}
const file = process.argv.find((one) => one.startsWith("--dart-define-from-file="))?.split("=")[1];
console.log(JSON.stringify({ args: process.argv.slice(2), defines: file && JSON.parse(require("fs").readFileSync(file)) }));`;
  put("bin/flutter", script);
  await $`chmod +x ${join(cli.folder, "bin/flutter")}`;
  const build = async (args: string[], options: string[] = []) =>
    cli.run(["mobile", "run", ...options, "--", join(cli.folder, "bin/flutter"), ...args]);
  const { args, defines } = JSON.parse((await build(["build", "appbundle"])).out);
  expect(defines).toEqual({ API_BASE_URL: "https://api.example.com/?a=1&b='2'", FLAVOR: "staging" });
  expect(args.slice(0, 2)).toEqual(["build", "appbundle"]);
  expect(JSON.parse((await build(["pub", "get"])).out).args).toEqual(["pub", "get"]);
  const shown = await cli.run(["mobile", "run", "--", "sh", "-c", 'cat "$HIRZ_DART_DEFINES"']);
  expect(JSON.parse(shown.out)).toEqual(defines);

  const missing = await build(["run"], ["--define", "NOT_THERE"]);
  expect([missing.code, missing.problems]).toEqual([5, expect.stringContaining("The app wants NOT_THERE")]);
  for (const name of ["ANDROID_KEYSTORE_PASSWORD", "IOS_PROFILE_WIDGET", "not-dart"])
    expect((await cli.run(["mobile", "define", name])).code).toBe(2);
  expect((await cli.run(["mobile", "define"])).out).toContain("API_BASE_URL, FLAVOR");
}, 60_000);

test("only what builds a Flutter app gets the values as an argument", () => {
  for (const [line, yes] of [
    ["flutter run --release", true],
    ["fvm flutter build ipa", true],
    ["flutter test integration_test", true],
    ["flutter pub get", false],
    ["bundle exec fastlane beta", false],
  ] as const)
    expect([line, takesDefines(line.split(" "))]).toEqual([line, yes]);
});
