import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isFlutterIpa } from "../../apps/cli/src/commands/mobile";
import { HeldFiles } from "../../apps/cli/src/held-files";
import { prepare, signingIn, xcconfig } from "../../apps/cli/src/mobile/ios";
import { type CommandLine, signedIn } from "../support/cli";
import { mobileFiles } from "../support/mobile";
import { owner, type TestServer, testServer } from "../support/server";

let server: TestServer;
let cli: CommandLine;
let files: Awaited<ReturnType<typeof mobileFiles>>;
const bun = process.execPath;
const team = "AB12CD34EF";
type Given = { name: string; data: string };
const bytesOf = ({ data }: Given) => Buffer.from(data, "base64");
const put = (path: string, content: string | Buffer) => {
  const whole = join(cli.folder, path);
  mkdirSync(join(whole, ".."), { recursive: true });
  writeFileSync(whole, content);
  return path;
};
beforeAll(async () => {
  files = await mobileFiles();
  server = await testServer();
  cli = await signedIn(server, await owner(server));
}, 60_000);
afterAll(async () => {
  await server.stop();
  await files.remove();
});

test("a Flutter app moves here with its key.properties, and builds with what comes back", async () => {
  expect((await cli.run(["mobile"])).code).toBe(1);
  const keystore = await files.keystore("upload-keystore.jks", "store-pass", "upload");
  put("android/app/upload-keystore.jks", bytesOf(keystore));
  put(
    "android/key.properties",
    "storePassword=store-pass\r\nkeyPassword=store-pass\r\nkeyAlias=upload\r\nstoreFile=upload-keystore.jks\r\n",
  );
  const play = await files.playAccount("robot@harbor.iam.gserviceaccount.com");
  await cli.json(["mobile", "add", "android/key.properties", put("play.json", bytesOf(play))]);
  const shown = await cli.run(["mobile"]);
  expect(shown).toMatchObject({ code: 0 });
  expect(shown.out).toContain("upload (Harbor Coffee)");
  expect(shown.out).toContain("robot@harbor.iam.gserviceaccount.com");
  expect((await cli.run(["mobile", "add", "play.json"])).out).toContain("there already");

  const build = put("android/app/build.gradle.kts", 'plugins {\n    id("com.android.application")\n}\n');
  const see = ["mobile", "run", "--", bun, "-e", "console.log(JSON.stringify(process.env))"];
  expect((await cli.run(see)).problems).toContain("hirz mobile setup");
  expect((await cli.json(["mobile", "setup"])).changed).toHaveLength(2);
  expect((await cli.json(["mobile", "setup"])).changed).toEqual([]);
  expect(readFileSync(join(cli.folder, build), "utf8")).toEndWith('\napply(from = "hirz-signing.gradle")\n');
  const written = readFileSync(join(cli.folder, "android/app/hirz-signing.gradle"), "utf8");
  expect(written).toContain('System.getenv("ANDROID_KEYSTORE")');
  expect(written).not.toContain("store-pass");

  const { out, problems } = await cli.run(see);
  const env = JSON.parse(out);
  expect(problems).toBe("");
  expect(env).toMatchObject({ ANDROID_KEYSTORE_PASSWORD: "store-pass", ANDROID_KEY_ALIAS: "upload" });
  expect(env.ANDROID_KEYSTORE).toEndWith("/upload-keystore.jks");
  expect(env.SUPPLY_JSON_KEY).toEndWith("/play-service-account.json");
  expect(existsSync(env.SUPPLY_JSON_KEY)).toBe(false);
  // The real program for keystores opens it with what is in the environment.
  const script = 'keytool -list -keystore "$ANDROID_KEYSTORE" -storepass "$ANDROID_KEYSTORE_PASSWORD"';
  expect((await cli.run(["mobile", "run", "--", "sh", "-c", script])).out).toContain("upload, ");
}, 60_000);

test("Groovy, native and other folders are found, and a folder without an app is told so", async () => {
  const at = join(cli.folder, "native");
  mkdirSync(join(at, "app"), { recursive: true });
  writeFileSync(join(at, "app/build.gradle"), "plugins {\n    id 'com.android.application'\n}");
  const run = (cwd: string) =>
    Bun.spawnSync([bun, join(import.meta.dir, "../../apps/cli/src/main.ts"), "mobile", "setup"], { cwd, env: cli.env });
  expect(run(at).exitCode).toBe(0);
  expect(readFileSync(join(at, "app/build.gradle"), "utf8")).toEndWith('\napply from: "hirz-signing.gradle"\n');
  const nothing = run(files.folder);
  expect([nothing.exitCode, nothing.stderr.toString()]).toEqual([2, expect.stringContaining("no Android app here")]);
});

test("the password comes from standard input, and a wrong one or another kind of file is refused", async () => {
  const mine = await files.certificate(team, 300, 'p"12 \\pass');
  put("distribution.p12", bytesOf(mine.file));
  const without = await cli.run(["mobile", "add", "distribution.p12"]);
  expect([without.code, without.problems]).toEqual([2, expect.stringContaining("--password-stdin")]);
  const wrong = await cli.run(["mobile", "add", "distribution.p12", "--password-stdin"], "wrong");
  expect([wrong.code, wrong.problems]).toEqual([2, expect.stringContaining("does not open")]);
  expect((await cli.run(["mobile", "add", put("notes.txt", "hello")])).code).toBe(2);
  const profile = await files.profile("com.harborcoffee.shop", team, 200, mine);
  put("Shop.mobileprovision", bytesOf(profile.file));
  put("AuthKey_2X9R4HXF34.p8", bytesOf(await files.storeKey("2X9R4HXF34")));
  const all = ["distribution.p12", "Shop.mobileprovision", "AuthKey_2X9R4HXF34.p8"];
  const added = await cli.run(
    ["mobile", "add", ...all, "--issuer", "57246542-96fe", "--password-stdin", "--path", "/ios"],
    'p"12 \\pass\n',
  );
  expect(added).toMatchObject({ code: 0, problems: "" });
  const { out, code } = await cli.run(["mobile", "--path", "/ios"]);
  expect(code).toBe(0);
  expect(out).toContain("com.harborcoffee.shop, app-store");
  const print = ["mobile", "run", "--path", "/ios", "--", bun, "-e"];
  const seen = JSON.parse(
    (
      await cli.run([
        ...print,
        `const { APP_STORE_CONNECT_API_KEY_PATH: json, API_PRIVATE_KEYS_DIR: folder } = process.env;
         const fs = require("fs");
         console.log(JSON.stringify([Object.keys(JSON.parse(fs.readFileSync(json))), fs.readdirSync(folder)]))`,
      ])
    ).out,
  );
  expect(seen).toEqual([["key_id", "issuer_id", "key", "in_house"], ["AuthKey_2X9R4HXF34.p8"]]);
}, 60_000);

/** A keychain that only remembers what it was told, for a computer that is not a Mac. */
function keychains(sha1: string, list = ["/Users/one/Library/Keychains/login.keychain-db"]) {
  const said: string[] = [];
  const state = { list, said, refuse: false };
  const tool = async (args: string[], input = "") => {
    said.push(args.join(" "), input);
    if (args[0] === "-i" && state.refuse) throw new Error("refused");
    if (args[0] === "find-identity") return `  1) ${sha1} "Apple Distribution"\n`;
    if (args.includes("-s")) state.list = args.slice(args.indexOf("-s") + 1);
    return args[0] === "list-keychains" ? state.list.map((one) => `    "${one}"\n`).join("") : "";
  };
  return { state, tool };
}
const home = () => mkdtempSync(join(files.folder, "home-"));
const secretsOf = (list: Record<string, string | Given>) => ({
  values: Object.fromEntries(Object.entries(list).map(([k, v]) => [k, typeof v === "string" ? v : v.data])),
  files: Object.fromEntries(Object.entries(list).flatMap(([k, v]) => (typeof v === "string" ? [] : [[k, v.name]]))),
});

test("for iOS a keychain, the profiles and the settings are there for the build, and nothing after it", async () => {
  const mine = await files.certificate(team, 300, 'p"12 \\pass');
  const [shop, widget] = await Promise.all([
    files.profile("com.harborcoffee.shop", team, 200, mine),
    files.profile("com.harborcoffee.shop.widget-2", team, 200, mine),
  ]);
  const signing = signingIn(
    secretsOf({
      IOS_CERTIFICATE: mine.file,
      IOS_CERTIFICATE_PASSWORD: 'p"12 \\pass',
      IOS_PROFILE: shop.file,
      IOS_PROFILE_WIDGET: widget.file,
      OTHER: "text",
    }),
  )!;
  const { state, tool } = keychains(signing.certificate.sha1);
  const login = state.list[0]!;
  const held = new HeldFiles({ XDG_RUNTIME_DIR: files.folder });
  const at = home();
  const folders = [
    "Library/MobileDevice/Provisioning Profiles",
    "Library/Developer/Xcode/UserData/Provisioning Profiles",
  ];
  // One that Xcode brought itself stays.
  mkdirSync(join(at, folders[0]!), { recursive: true });
  writeFileSync(join(at, folders[0]!, `${shop.uuid}.mobileprovision`), "own");
  const { env, end, packed } = await prepare(signing, held, tool, at);

  const keychain = join(held.folder, "hirz.keychain-db");
  expect(state.list).toEqual([keychain, login]);
  // A password is never an argument, where every program on the computer could read it.
  const [arguments_, inputs] = [state.said.filter((_, i) => i % 2 === 0), state.said.filter((_, i) => i % 2 === 1)];
  expect(arguments_.join("\n")).not.toContain("pass");
  expect(inputs.join("\n")).toContain('-P "p\\"12 \\\\pass"');
  expect(readdirSync(held.folder).sort()).toEqual(["certificate", "export", "xcode"]);
  expect(readdirSync(join(held.folder, "certificate"))).toEqual([]);
  for (const folder of folders)
    expect(readdirSync(join(at, folder)).sort()).toEqual(
      [shop.uuid, widget.uuid].map((u) => `${u}.mobileprovision`).sort(),
    );

  const config = readFileSync(env.XCODE_XCCONFIG_FILE!, "utf8");
  expect(config).toContain(`HIRZ_PROFILE_com_harborcoffee_shop = ${shop.uuid}\n`);
  expect(config).toContain(`HIRZ_PROFILE_com_harborcoffee_shop_widget_2 = ${widget.uuid}\n`);
  expect(config).toContain("DEVELOPMENT_TEAM = AB12CD34EF\n");
  expect(packed).toBe(env.GYM_EXPORT_OPTIONS);
  const options = readFileSync(packed!, "utf8");
  for (const part of [
    "<key>method</key><string>app-store-connect</string>",
    `<key>com.harborcoffee.shop.widget-2</key><string>${widget.uuid}</string>`,
    "<key>teamID</key><string>AB12CD34EF</string>",
  ])
    expect(options).toContain(part);

  // Somebody opened another keychain in the meantime. It stays.
  state.list.push("/Users/one/other.keychain-db");
  await end();
  held.remove();
  expect(state.list).toEqual([login, "/Users/one/other.keychain-db"]);
  expect(readdirSync(join(at, folders[0]!))).toEqual([`${shop.uuid}.mobileprovision`]);
  expect(readFileSync(join(at, folders[0]!, `${shop.uuid}.mobileprovision`), "utf8")).toBe("own");
  expect(readdirSync(join(at, folders[1]!))).toEqual([]);
  expect(existsSync(held.folder)).toBe(false);
}, 30_000);

test("what cannot sign is refused before the build, and a keychain that refuses leaves nothing", async () => {
  const [mine, other, old] = await Promise.all([
    files.certificate(team, 300, "pass"),
    files.certificate(team, 300, "pass"),
    files.certificate(team, 300, "pass"),
  ]);
  const shop = await files.profile("com.harborcoffee.shop", team, 200, other);
  const past = await files.profile("com.harborcoffee.shop", team, -1, old);
  const base = { IOS_CERTIFICATE: mine.file, IOS_CERTIFICATE_PASSWORD: "pass" };
  expect(signingIn(secretsOf({ OTHER: "text" }))).toBeUndefined();
  expect(() => signingIn(secretsOf({ IOS_PROFILE: shop.file }))).toThrow("no IOS_CERTIFICATE");
  expect(() => signingIn(secretsOf({ ...base, IOS_CERTIFICATE_PASSWORD: "x" }))).toThrow("does not open");
  expect(() => signingIn(secretsOf({ ...base, IOS_PROFILE: shop.file }))).toThrow("another certificate");
  const ended = { ...base, IOS_CERTIFICATE: old.file, IOS_PROFILE: past.file };
  expect(() => signingIn(secretsOf(ended))).toThrow("has ended");

  const signing = signingIn(secretsOf(base))!;
  const { state, tool } = keychains(signing.certificate.sha1);
  const before = [...state.list];
  state.refuse = true;
  const held = new HeldFiles({ XDG_RUNTIME_DIR: files.folder });
  await expect(prepare(signing, held, tool, home())).rejects.toThrow("refused");
  held.remove();
  expect(state.list).toEqual(before);
}, 30_000);

test("keychains that a killed build left in the list go with the next one", async () => {
  const mine = await files.certificate(team, 300, "pass");
  const signing = signingIn(secretsOf({ IOS_CERTIFICATE: mine.file, IOS_CERTIFICATE_PASSWORD: "pass" }))!;
  const { state, tool } = keychains(signing.certificate.sha1, ["/tmp/hirz-files-99-abc/hirz.keychain-db", "/login"]);
  const held = new HeldFiles({ XDG_RUNTIME_DIR: files.folder });
  const { end } = await prepare(signing, held, tool, home());
  expect(state.list).toEqual([join(held.folder, "hirz.keychain-db"), "/login"]);
  await end();
  held.remove();
  expect(state.list).toEqual(["/login"]);
});

test("Flutter is told how to pack only when nobody said it", () => {
  for (const [line, yes] of [
    ["flutter build ipa", true],
    ["fvm flutter build ipa --release", true],
    ["/opt/flutter/bin/flutter --verbose build ipa", true],
    ["flutter build ipa --export-method ad-hoc", false],
    ["flutter build ipa --no-codesign", false],
    ["flutter build appbundle", false],
    ["fastlane beta", false],
  ] as const)
    expect([line, isFlutterIpa(line.split(" "))]).toEqual([line, yes]);
});

test("a profile for several apps is for apps and extensions, and never for a library", async () => {
  const mine = await files.certificate(team, 300, "p12-pass");
  const [wide, widget] = await Promise.all([
    files.profile("com.harborcoffee.*", team, 200, mine),
    files.profile("com.harborcoffee.shop.widget", team, 200, mine),
  ]);
  const signing = signingIn(
    secretsOf({
      IOS_CERTIFICATE: mine.file,
      IOS_CERTIFICATE_PASSWORD: "p12-pass",
      IOS_PROFILE: wide.file,
      IOS_PROFILE_WIDGET: widget.file,
    }),
  )!;
  const text = xcconfig(signing, "/tmp/hirz.keychain-db");
  const settings = Object.fromEntries(
    text.split("\n").flatMap((line) => {
      const [name, value] = line.split(" = ");
      return value ? [[name!, value]] : [];
    }),
  );
  // What Xcode does with the setting: the inner names first, and an unknown one is empty.
  const profileOf = (PRODUCT_BUNDLE_IDENTIFIER: string, PRODUCT_TYPE: string) => {
    const known: Record<string, string> = { ...settings, PRODUCT_BUNDLE_IDENTIFIER, PRODUCT_TYPE };
    let value = settings["PROVISIONING_PROFILE_SPECIFIER[sdk=iphoneos*]"]!;
    for (let last = ""; last !== value; ) {
      last = value;
      value = value.replace(/\$\((\w+)(:c99extidentifier|:default=([^()$]*))?\)/, (_, name, how, other = "") =>
        how === ":c99extidentifier" ? known[name]!.replace(/\W/g, "_") : known[name] || other,
      );
    }
    return value;
  };
  const kind = (name: string) => `com.apple.product-type.${name}`;
  expect(profileOf("com.harborcoffee.shop", kind("application"))).toBe(wide.uuid);
  expect(profileOf("com.harborcoffee.shop.share", kind("app-extension"))).toBe(wide.uuid);
  expect(profileOf("com.harborcoffee.shop.widget", kind("app-extension"))).toBe(widget.uuid);
  for (const library of ["bundle", "framework", "library.static", "objfile"])
    expect(profileOf("url-launcher-ios", kind(library))).toBe("");
}, 30_000);
