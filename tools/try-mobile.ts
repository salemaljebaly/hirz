/**
 * Tries the signing of apps on a real Mac, with Flutter and Xcode: `bun tools/try-mobile.ts [android] [ios]`.
 * Nothing needs an Apple account: the certificate and the profiles are made here, and no device takes them.
 * It works in a new folder, and compares the keychains and the profiles of this computer before and after.
 */
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import { HeldFiles, pathsOf } from "../apps/cli/src/held-files";
import { prepare, signingIn } from "../apps/cli/src/mobile/ios";
import { mobileFiles } from "../tests/support/mobile";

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

if (wants("ios")) {
  const team = "AB12CD34EF";
  const mine = await files.certificate(team, 300, 'p"12 \\pass');
  const profile = await files.profile("com.harborcoffee.shop", team, 200, mine);
  const signing = signingIn({
    values: {
      IOS_CERTIFICATE: mine.file.data,
      IOS_CERTIFICATE_PASSWORD: 'p"12 \\pass',
      IOS_PROFILE: profile.file.data,
    },
    files: { IOS_CERTIFICATE: mine.file.name, IOS_PROFILE: profile.file.name },
  })!;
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
      const pods =
        await $`xcodebuild -showBuildSettings -project ios/Pods/Pods.xcodeproj -alltargets -sdk iphoneos -json`
          .cwd(app)
          .env({ ...process.env, ...env })
          .quiet()
          .nothrow();
      const targets = JSON.parse(pods.stdout.toString() || "[]") as {
        target: string;
        buildSettings: Record<string, string>;
      }[];
      say(
        "no pod gets a profile",
        targets.every(({ buildSettings: s }) => !s.PROVISIONING_PROFILE_SPECIFIER),
        targets.map(({ target, buildSettings: s }) => `${target} | ${s.PROVISIONING_PROFILE_SPECIFIER}`).join("\n") ||
          "There are no pods.",
      );
      writeFileSync(join(folder, "options.plist"), readFileSync(env.HIRZ_EXPORT_OPTIONS!));
      const lint = await $`plutil -lint ${join(folder, "options.plist")}`.quiet().nothrow();
      say("the options for packing are a property list", lint.exitCode === 0, lint.stdout.toString());
      const help = await $`xcrun altool --help`.quiet().nothrow();
      say(
        "altool looks in API_PRIVATE_KEYS_DIR",
        (help.stdout.toString() + help.stderr.toString()).includes("API_PRIVATE_KEYS_DIR"),
      );
      // Nobody trusts the certificate, so this ends with an error. It has to be about that, and not about a missing one.
      const built = await $`flutter build ipa --release --export-options-plist=${env.HIRZ_EXPORT_OPTIONS!}`
        .cwd(app)
        .env({ ...process.env, ...env })
        .quiet()
        .nothrow();
      console.log(
        `  A whole build ended with ${built.exitCode}:\n${(built.stdout.toString() + built.stderr.toString()).trim().split("\n").slice(-15).join("\n")}`,
      );
    } finally {
      await end();
    }
  } finally {
    held.remove();
  }
  const after = [await list(), ...profilesOf()];
  say("the keychains and the profiles are as they were", JSON.stringify(after) === JSON.stringify(before), after[0]);
}
await files.remove();
console.log(`${wrong ? `${wrong} went wrong.` : "All fine."} The app is still in ${folder}.`);
process.exit(wrong ? 1 : 0);
