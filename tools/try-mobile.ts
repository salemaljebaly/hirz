/**
 * Tries the signing of apps on a real Mac, with Flutter and Xcode: `bun tools/try-mobile.ts [android] [ios] [values]`.
 * Nothing needs an Apple account: the certificate and the profiles are made here, and no device takes them.
 * The part `values` needs the PostgreSQL of the tests. It works in a new folder, and compares the keychains and the profiles of this computer before and after.
 */
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pfxOf } from "@hirz/certificates";
import { $ } from "bun";
import { HeldFiles, pathsOf } from "../apps/cli/src/held-files";
import { prepare, signingIn } from "../apps/cli/src/mobile/ios";
import { signedIn } from "../tests/support/cli";
import { mobileFiles } from "../tests/support/mobile";
import { owner, testServer } from "../tests/support/server";

const asked = process.argv.slice(2);
const wants = (what: string) => !asked.length || asked.includes(what);
const cli = join(import.meta.dir, "../apps/cli/src/main.ts");
const folder = mkdtempSync(join(tmpdir(), "hirz-try-"));
const files = await mobileFiles();
const app = join(folder, "shop");
let wrong = 0;
const say = (what: string, fine: boolean, more = "") => {
  if (!fine) wrong++;
  console.log(`${fine ? "✓" : "✗"} ${what}${more ? `\n    ${more.trim().split("\n").slice(-6).join("\n    ")}` : ""}`);
};
const profilesOf = () =>
  ["Library/MobileDevice/Provisioning Profiles", "Library/Developer/Xcode/UserData/Provisioning Profiles"].map(
    (path) => {
      try {
        return readdirSync(join(homedir(), path)).sort().join();
      } catch {
        return "";
      }
    },
  );

console.log(`Working in ${folder}`);
await $`flutter create --org com.harborcoffee --platforms android,ios --project-name shop ${app}`.quiet();

if (wants("android")) {
  const keystore = await files.keystore("upload.jks", "store-pass", "upload");
  const listed = await $`keytool -list -v -keystore ${join(files.folder, "upload.jks")} -storepass store-pass`
    .quiet()
    .text();
  const own = /SHA256: ([0-9A-F:]+)/.exec(listed)![1]!;
  const bundle = join(app, "build/app/outputs/bundle/release/app-release.aab");
  const signer = async () =>
    /SHA256: ([0-9A-F:]+)/.exec(await $`keytool -printcert -jarfile ${bundle}`.quiet().text())?.[1];
  const setUp = await $`bun ${cli} mobile setup`.cwd(app).quiet().nothrow();
  say("hirz mobile setup", setUp.exitCode === 0, setUp.stdout.toString() + setUp.stderr.toString());
  const plain = await $`flutter build appbundle --release`.cwd(app).quiet().nothrow();
  say("a build without Hirz works as before", plain.exitCode === 0, plain.exitCode ? plain.stderr.toString() : "");
  if (!plain.exitCode) say("and is not signed with the key", (await signer()) !== own);
  const held = new HeldFiles(process.env);
  const values = {
    ANDROID_KEYSTORE: keystore.data,
    ANDROID_KEYSTORE_PASSWORD: "store-pass",
    ANDROID_KEY_ALIAS: "upload",
    ANDROID_KEY_PASSWORD: "store-pass",
  };
  const env = { ...process.env, ...values, ...pathsOf({ values, files: { ANDROID_KEYSTORE: keystore.name } }, held) };
  const signed = await $`flutter build appbundle --release`.cwd(app).env(env).quiet().nothrow();
  held.remove();
  say("a build with Hirz", signed.exitCode === 0, signed.exitCode ? signed.stderr.toString() : "");
  if (!signed.exitCode) say("is signed with the key", (await signer()) === own, own);
}

/** One that signs itself. codesign takes no other that is not from Apple. */
async function certificateOf(team: string, password: string) {
  const [key, pem] = [join(files.folder, "own.key"), join(files.folder, "own.pem")];
  const name = `Apple Distribution: Harbor Coffee (${team})`;
  const uses = ["-addext", "keyUsage=critical,digitalSignature", "-addext", "extendedKeyUsage=critical,codeSigning"];
  await $`openssl req -x509 -newkey rsa:2048 -nodes -days 300 -keyout ${key} -out ${pem} -subj ${`/CN=${name}/OU=${team}/O=Harbor Coffee`} ${uses}`.quiet();
  const own = { pem: readFileSync(pem, "utf8"), key: readFileSync(key, "utf8") };
  const bytes = await pfxOf({ certificate: own.pem, chain: "", key: own.key }, password, name);
  return { ...own, file: { name: "distribution.p12", data: Buffer.from(bytes).toString("base64") } };
}

if (wants("ios")) {
  const team = "AB12CD34EF";
  const password = 'p"12 \\pass';
  const mine = await certificateOf(team, password);
  const profile = await files.profile("com.harborcoffee.shop", team, 200, mine);
  const wide = await files.profile("com.harborcoffee.*", team, 200, mine);
  const signingWith = ({ file }: typeof profile) =>
    signingIn({
      values: { IOS_CERTIFICATE: mine.file.data, IOS_CERTIFICATE_PASSWORD: password, IOS_PROFILE: file.data },
      files: { IOS_CERTIFICATE: mine.file.name, IOS_PROFILE: file.name },
    })!;
  const signing = signingWith(profile);
  const list = () => $`security list-keychains -d user`.quiet().text();
  const before = [await list(), ...profilesOf()];
  const held = new HeldFiles(process.env);
  try {
    const { env, end } = await prepare(signing, held);
    try {
      const { HIRZ_KEYCHAIN: keychain } = env as { HIRZ_KEYCHAIN: string };
      say("the keychain is first in the list", (await list()).trim().startsWith(`"${keychain}"`), await list());
      const tried = join(folder, "tried");
      await $`cp /bin/echo ${tried} && codesign --remove-signature ${tried}`.quiet().nothrow();
      // It would wait for ever if a window asked for the password.
      const sign = Bun.spawnSync(["codesign", "-f", "-s", signing.certificate.sha1, "--keychain", keychain, tried], {
        timeout: 30_000,
      });
      say("codesign signs without asking anybody", sign.exitCode === 0, sign.stderr.toString());
      const seen = await $`codesign -dvv ${tried}`.quiet().nothrow();
      say("with our certificate", seen.stderr.toString().includes(signing.certificate.name), seen.stderr.toString());

      await $`flutter pub add url_launcher shared_preferences`.cwd(app).quiet().nothrow();
      await $`flutter build ios --config-only --release --no-codesign`.cwd(app).quiet().nothrow();
      for (const sdk of ["iphoneos", "iphonesimulator"]) {
        const shown =
          await $`xcodebuild -showBuildSettings -workspace ios/Runner.xcworkspace -scheme Runner -configuration Release -sdk ${sdk} -json`
            .cwd(app)
            .env({ ...process.env, ...env })
            .quiet()
            .nothrow();
        const all = JSON.parse(shown.stdout.toString() || "[]") as {
          target: string;
          buildSettings: Record<string, string>;
        }[];
        const lines = all.map(({ target, buildSettings: s }) =>
          [
            target,
            s.PRODUCT_BUNDLE_IDENTIFIER,
            s.CODE_SIGN_STYLE,
            s.CODE_SIGN_IDENTITY,
            s.PROVISIONING_PROFILE_SPECIFIER,
            s.DEVELOPMENT_TEAM,
          ].join(" | "),
        );
        const runner = all.find(({ target }) => target === "Runner")?.buildSettings;
        const own = runner?.PROVISIONING_PROFILE_SPECIFIER === profile.uuid && runner?.CODE_SIGN_STYLE === "Manual";
        say(
          sdk === "iphoneos" ? "Xcode takes the profile for the app" : "and not for a simulator",
          own === (sdk === "iphoneos"),
          lines.join("\n") || shown.stderr.toString(),
        );
      }
      writeFileSync(join(folder, "options.plist"), readFileSync(env.HIRZ_EXPORT_OPTIONS!));
      const lint = await $`plutil -lint ${join(folder, "options.plist")}`.quiet().nothrow();
      say("the options for packing are a property list", lint.exitCode === 0, lint.stdout.toString());
      const help = await $`xcrun altool --help`.quiet().nothrow();
      say(
        "altool looks in API_PRIVATE_KEYS_DIR",
        (help.stdout.toString() + help.stderr.toString()).includes("API_PRIVATE_KEYS_DIR"),
      );
    } finally {
      await end();
    }
    // Xcode takes no profile that is not from Apple, so a whole build ends with an error. Which one it is says how far
    // it got: the app has to ask for its profile, and no library may have been given one.
    for (const [name, one] of [
      ["for one app", profile],
      ["for several apps", wide],
    ] as const) {
      const held = new HeldFiles(process.env);
      const { env, end } = await prepare(signingWith(one), held);
      try {
        const built =
          await $`xcodebuild archive -workspace ios/Runner.xcworkspace -scheme Runner -configuration Release -destination generic/platform=iOS -archivePath ${join(folder, "tried.xcarchive")}`
            .cwd(app)
            .env({ ...process.env, ...env })
            .quiet()
            .nothrow();
        const errors = [
          ...new Set(
            (built.stdout.toString() + built.stderr.toString()).split("\n").filter((line) => /error:/.test(line)),
          ),
        ].join("\n");
        say(
          `with a profile ${name} no library gets it, and the app asks for it`,
          !errors.includes("does not support provisioning profiles") && errors.includes(one.uuid),
          errors,
        );
      } finally {
        await end();
        held.remove();
      }
    }
  } finally {
    held.remove();
  }
  const after = [await list(), ...profilesOf()];
  say("the keychains and the profiles are as they were", JSON.stringify(after) === JSON.stringify(before), after[0]);
}

if (wants("values")) {
  const server = await testServer();
  try {
    const person = await signedIn(server, await owner(server));
    const url = "https://api.example.com/?a=1&b='2'";
    await person.json(["set", `API_BASE_URL=${url}`, "DB_PASSWORD=private"]);
    // The link of the folder and the sign-in go along with the app.
    const link = JSON.parse(readFileSync(join(person.folder, ".hirz.json"), "utf8"));
    writeFileSync(join(app, ".hirz.json"), JSON.stringify(link));
    const env = { ...process.env, HIRZ_URL: server.url, HIRZ_TOKEN: person.token, HIRZ_NO_KEYCHAIN: "1" };
    const named = await $`bun ${cli} mobile define API_BASE_URL`.cwd(app).env(env).quiet().nothrow();
    say("hirz mobile define", named.exitCode === 0, named.stderr.toString());
    writeFileSync(
      join(app, "test/values_test.dart"),
      [
        "import 'package:flutter_test/flutter_test.dart';",
        `void main() => test('values', () {`,
        `  expect(const String.fromEnvironment('API_BASE_URL'), ${JSON.stringify(url)});`,
        "  expect(const String.fromEnvironment('DB_PASSWORD'), '');",
        "});",
      ].join("\n"),
    );
    const seen = await $`bun ${cli} mobile run -- flutter test test/values_test.dart`
      .cwd(app)
      .env(env)
      .quiet()
      .nothrow();
    const said = seen.stdout.toString() + seen.stderr.toString();
    say("Dart reads the value that was named, and no other", seen.exitCode === 0, seen.exitCode ? said : "");
  } finally {
    await server.stop();
  }
}
await files.remove();
console.log(`${wrong ? `${wrong} went wrong.` : "All fine."} The app is still in ${folder}.`);
process.exit(wrong ? 1 : 0);
