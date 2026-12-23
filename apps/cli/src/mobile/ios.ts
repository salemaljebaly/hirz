import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type KeyEntry, type Profile, readKeystore, readProfile } from "@hirz/certificates";
import { iosNames, isProfileName } from "@hirz/contracts";
import type { HeldFiles } from "../held-files";
import type { Loaded } from "../load";
import { exits, Stop } from "../output";

const names = iosNames;
const stop = (message: string, hint?: string) => new Stop(message, "signing_failed", exits.failed, hint);

export type Signing = {
  certificate: { bytes: Buffer; password: string; sha1: string; name: string; team: string | null };
  profiles: (Profile & { secret: string; bytes: Buffer })[];
};
const bytesOf = ({ values }: Pick<Loaded, "values">, name: string) => Buffer.from(values[name]!, "base64");
const sha1 = (pem: string) =>
  new Bun.CryptoHasher("sha1")
    .update(Buffer.from(pem.replace(/-----[^-]+-----|\s/g, ""), "base64"))
    .digest("hex")
    .toUpperCase();

/** What signs an iOS app, out of the secrets. Whatever is wrong is said before the build and not in the middle of it. */
export function signingIn(loaded: Pick<Loaded, "values" | "files">): Signing | undefined {
  const { values, files } = loaded;
  const kept = Object.keys(files).filter(isProfileName);
  if (!files[names.certificate]) {
    if (!kept.length) return;
    throw stop(`There are provisioning profiles, and no ${names.certificate} to sign with.`);
  }
  const bytes = bytesOf(loaded, names.certificate);
  const password = values[names.password] ?? "";
  let entry: KeyEntry | undefined;
  try {
    entry = readKeystore(bytes, password).entries.find(({ certificate }) => certificate);
  } catch {
    throw stop(`${names.password} does not open ${names.certificate}.`);
  }
  if (!entry?.certificate) throw stop(`There is no private key in ${names.certificate}.`);
  const { pem, subject, until, fingerprint } = entry.certificate;
  const name = subject.commonName ?? "";
  if (until.getTime() < Date.now()) throw stop(`The certificate ${name} has ended. Make a new one at Apple.`);
  const profiles = kept.map((secret) => {
    const content = bytesOf(loaded, secret);
    const profile = readProfile(content);
    if (profile.until.getTime() < Date.now()) throw stop(`The profile ${profile.name} (${secret}) has ended.`);
    if (!profile.certificates.includes(fingerprint))
      throw stop(`The profile ${profile.name} (${secret}) was made for another certificate than ${name}.`);
    return { ...profile, secret, bytes: content };
  });
  return { certificate: { bytes, password, sha1: sha1(pem), name, team: subject.unit ?? null }, profiles };
}

const variable = (what: "PROFILE" | "WIDE", name: string) => `HIRZ_${what}_${name.replace(/[^A-Za-z0-9]/g, "_")}`;
/** What Xcode packs with a profile. A library that is given one ends the build. */
const packed = [
  "application",
  "application.messages",
  "application.on-demand-install-capable",
  "application.watchapp2",
  "app-extension",
  "app-extension.messages",
  "app-extension.messages-sticker-pack",
  "extensionkit-extension",
  "watchkit2-extension",
].map((kind) => `com.apple.product-type.${kind}`);
/**
 * Settings that win over the ones of the project, only for a build that runs on
 * a device. Each target finds the profile of its own bundle id. A profile for
 * several apps is for every app and extension without one of its own. Libraries
 * get none, because Xcode refuses to build one that has a profile.
 */
export function xcconfig({ certificate, profiles }: Signing, keychain: string) {
  const team = profiles[0]?.team.id ?? certificate.team;
  const device = "[sdk=iphoneos*]";
  const exact = profiles.filter(({ app }) => !app.includes("*"));
  const wide = profiles.find(({ app }) => app.includes("*"));
  return [
    "// Made by Hirz for this build.",
    ...(team ? [`DEVELOPMENT_TEAM = ${team}`] : []),
    `CODE_SIGN_STYLE${device} = Manual`,
    `CODE_SIGN_IDENTITY${device} = ${certificate.sha1}`,
    `OTHER_CODE_SIGN_FLAGS${device} = $(inherited) --keychain "${keychain}"`,
    ...exact.map(({ app, uuid }) => `${variable("PROFILE", app)} = ${uuid}`),
    ...(wide ? packed.map((kind) => `${variable("WIDE", kind)} = ${wide.uuid}`) : []),
    `PROVISIONING_PROFILE_SPECIFIER${device} = $(HIRZ_PROFILE_$(PRODUCT_BUNDLE_IDENTIFIER:c99extidentifier)${wide ? ":default=$(HIRZ_WIDE_$(PRODUCT_TYPE:c99extidentifier))" : ""})`,
    "",
  ].join("\n");
}

const kinds = {
  "app-store": "app-store-connect",
  "ad-hoc": "release-testing",
  enterprise: "enterprise",
  development: "debugging",
} as const;
const escaped = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** How Xcode packs the archive. */
export function exportOptions({ certificate, profiles }: Signing) {
  const [first] = profiles;
  if (!first) return;
  const line = (key: string, value: string) => `  <key>${key}</key><string>${escaped(value)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${line("method", kinds[first.kind])}
${line("signingStyle", "manual")}
${line("signingCertificate", certificate.sha1)}
${line("teamID", first.team.id)}
  <key>manageAppVersionAndBuildNumber</key><false/>
  <key>provisioningProfiles</key><dict>
${profiles
  .filter(({ kind }) => kind === first.kind)
  .map(({ app, uuid }) => `  ${line(app, uuid)}`)
  .join("\n")}
  </dict>
</dict></plist>
`;
}

type Tool = (args: string[], input?: string) => Promise<string>;
/** Apple's program for keychains. Passwords go to its input, because everybody can read the arguments of a program. */
const security: Tool = async (args, input) => {
  const child = Bun.spawn(["/usr/bin/security", ...args], {
    stdin: new TextEncoder().encode(input ?? ""),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, problems] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if ((await child.exited) !== 0 || (input !== undefined && /returned -?\d|SecKeychain|error/i.test(problems)))
    throw stop(`The keychain refused: ${problems.trim().split("\n").at(-1)}`);
  return out;
};
const quoted = (text: string) => `"${text.replace(/[\\"]/g, "\\$&")}"`;
const listed = async (tool: Tool) =>
  (await tool(["list-keychains", "-d", "user"])).split("\n").flatMap((line) => /"(.+)"/.exec(line)?.[1] ?? []);
const isOurs = (path: string) => /\/hirz-files-\d+-[^/]+\/hirz\.keychain-db$/.test(path);

/** Everything Xcode needs to sign, for as long as one build runs. */
export async function prepare(signing: Signing, held: HeldFiles, tool: Tool = security, home = homedir()) {
  const { certificate, profiles } = signing;
  const keychain = join(held.folder, "hirz.keychain-db");
  const added: string[] = [];
  let trusted = false;
  /** Only ours goes. What a person or another build added in the meantime stays, and so does its order. */
  const end = async () => {
    for (const path of added) rmSync(path, { force: true });
    const now = await listed(tool);
    const rest = now.filter((path) => path !== keychain && !(isOurs(path) && !existsSync(path)));
    if (rest.length !== now.length) await tool(["list-keychains", "-d", "user", "-s", ...rest]);
    if (existsSync(keychain)) await tool(["delete-keychain", keychain]);
  };
  try {
    const password = randomBytes(24).toString("hex");
    const file = held.put("certificate", "certificate.p12", certificate.bytes);
    const at = quoted(keychain);
    const uses = ["/usr/bin/codesign", "/usr/bin/security", "/usr/bin/productbuild", "/usr/bin/xcodebuild"];
    await tool(
      ["-i"],
      [
        `create-keychain -p ${password} ${at}`,
        // It locks itself after six hours, for a build that was forgotten.
        `set-keychain-settings -u -t 21600 ${at}`,
        `unlock-keychain -p ${password} ${at}`,
        `import ${quoted(file)} -k ${at} -f pkcs12 -P ${quoted(certificate.password)} ${uses.map((one) => `-T ${one}`).join(" ")}`,
        // Without this a window would ask for the password at every file that is signed.
        `set-key-partition-list -S apple-tool:,apple:,codesign: -s -k ${password} ${at}`,
        "",
      ].join("\n"),
    );
    rmSync(file, { force: true });
    if (!(await tool(["find-identity", "-p", "codesigning", keychain])).includes(certificate.sha1))
      throw stop(
        "The certificate did not get into the keychain.",
        "Export it once more from Keychain Access, together with its private key.",
      );
    trusted = (await tool(["find-identity", "-v", "-p", "codesigning", keychain])).includes(certificate.sha1);
    const before = (await listed(tool)).filter((path) => !isOurs(path) || existsSync(path));
    await tool(["list-keychains", "-d", "user", "-s", keychain, ...before]);

    // Xcode 16 looks in the second place, and older ones and other tools in the first.
    for (const folder of [
      "Library/MobileDevice/Provisioning Profiles",
      "Library/Developer/Xcode/UserData/Provisioning Profiles",
    ].map((path) => join(home, path))) {
      mkdirSync(folder, { recursive: true });
      for (const { uuid, bytes } of profiles) {
        const path = join(folder, `${uuid}.mobileprovision`);
        // One that is there already is somebody's own, and it is the same one.
        if (existsSync(path)) continue;
        writeFileSync(path, bytes);
        added.push(path);
      }
    }
  } catch (error) {
    await end();
    throw error;
  }
  const options = exportOptions(signing);
  const packed = options && held.put("export", "ExportOptions.plist", options);
  const env: Record<string, string> = {
    HIRZ_KEYCHAIN: keychain,
    XCODE_XCCONFIG_FILE: held.put("xcode", "hirz.xcconfig", xcconfig(signing, keychain)),
    ...(packed && { HIRZ_EXPORT_OPTIONS: packed, GYM_EXPORT_OPTIONS: packed }),
  };
  return { env, end, packed, trusted };
}
