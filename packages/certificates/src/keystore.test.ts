import { afterAll, beforeAll, expect, test } from "bun:test";
import { createPrivateKey, createPublicKey, X509Certificate } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import { Authority, newPair, pfxOf, readKeystore, readProfile, WrongPassword } from ".";

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "hirz-keystore-"));
});
afterAll(() => rm(folder, { recursive: true, force: true }));
const at = (name: string) => join(folder, name);
const name = "CN=Harbor Coffee, O=Harbor Coffee, C=LY";

const matches = (key: string, pem: string) =>
  createPublicKey(createPrivateKey(key)).equals(new X509Certificate(pem).publicKey);

test("a keystore that keytool made today is read: its alias, its certificate and its key", async () => {
  const file = at("upload.keystore");
  await $`keytool -genkeypair -keystore ${file} -storepass store-pass-1 -alias Upload -keyalg RSA -keysize 2048 -validity 10000 -dname ${name}`.quiet();
  const listed = (await $`keytool -list -v -keystore ${file} -storepass store-pass-1`.quiet()).stdout.toString();
  const { format, entries } = readKeystore(await readFile(file), "store-pass-1");
  expect([format, entries.length, entries[0]!.alias]).toEqual(["PKCS12", 1, "upload"]);
  const [{ certificate, open }] = entries as [(typeof entries)[0]];
  expect(listed).toContain(certificate!.fingerprint);
  expect(certificate!.subject.commonName).toBe("Harbor Coffee");
  expect(matches(open("store-pass-1"), certificate!.pem)).toBe(true);
  for (const wrong of ["", "store-pass-2", "كلمة"])
    expect(() => readKeystore(Buffer.from([]), wrong)).toThrow("This is not a keystore");
  expect(() => readKeystore(new Uint8Array(0), "x")).toThrow();
  const bytes = await readFile(file);
  for (const wrong of ["", "store-pass-2", "كلمة"]) expect(() => readKeystore(bytes, wrong)).toThrow(WrongPassword);
}, 30_000);

test("an old Java keystore with two passwords and two keys is read", async () => {
  const file = at("old.jks");
  for (const alias of ["first", "second"])
    await $`keytool -genkeypair -storetype JKS -keystore ${file} -storepass store-pass-1 -keypass ${`key-${alias}`} -alias ${alias} -keyalg RSA -keysize 2048 -validity 9000 -dname ${name}`.quiet();
  const bytes = await readFile(file);
  const { format, entries } = readKeystore(bytes, "store-pass-1");
  expect([format, entries.map(({ alias }) => alias).sort()]).toEqual(["JKS", ["first", "second"]]);
  for (const { alias, certificate, open } of entries) {
    expect(matches(open(`key-${alias}`), certificate!.pem)).toBe(true);
    expect(() => open("store-pass-1")).toThrow(WrongPassword);
  }
  expect(() => readKeystore(bytes, "other")).toThrow(WrongPassword);
  // One bit in the middle, and a file that ends too early.
  const flipped = Buffer.from(bytes);
  flipped[600]! ^= 1;
  expect(() => readKeystore(flipped, "store-pass-1")).toThrow(WrongPassword);
  expect(() => readKeystore(bytes.subarray(0, 700), "store-pass-1")).toThrow();
}, 30_000);

test("certificates are read in every lock that OpenSSL and a Mac write", async () => {
  const root = await Authority.make("Test authority", "rsa-2048", 100);
  const own = await newPair("rsa-2048");
  const title = "Apple Distribution: Harbor Coffee (AB12CD34EF)";
  const subject = { commonName: title, unit: "AB12CD34EF", organization: "Harbor Coffee" };
  const leaf = root.sign({ name: subject, key: own.publicKey, days: 90, for: "code" });
  await writeFile(at("own.key"), own.key);
  await writeFile(at("own.pem"), leaf);
  await writeFile(at("root.pem"), root.certificate);
  const ways: Record<string, string[]> = {
    // The keychain of a Mac writes this one: RC2 with 40 bits for the certificate and 3DES for the key.
    mac: ["-legacy"],
    modern: [],
    "3des": ["-legacy", "-certpbe", "PBE-SHA1-3DES", "-keypbe", "PBE-SHA1-3DES"],
    "rc2-128": ["-legacy", "-certpbe", "PBE-SHA1-RC2-128", "-keypbe", "PBE-SHA1-2DES"],
    aes128: ["-certpbe", "AES-128-CBC", "-keypbe", "AES-192-CBC", "-macalg", "sha512"],
    open: ["-certpbe", "NONE", "-keypbe", "NONE", "-macalg", "sha384"],
    unchecked: ["-nomac"],
  };
  for (const [way, options] of Object.entries(ways)) {
    const file = at(`${way}.p12`);
    await $`openssl pkcs12 -export ${options} -inkey ${at("own.key")} -in ${at("own.pem")} -certfile ${at("root.pem")} -name "My key é" -passout pass:p12-pass -out ${file}`.quiet();
    const bytes = await readFile(file);
    const { entries } = readKeystore(bytes, "p12-pass");
    expect([way, entries.length, entries[0]!.alias, entries[0]!.certificate?.subject]).toEqual([
      ...[way, 1, "My key é"],
      expect.objectContaining(subject),
    ]);
    expect(matches(entries[0]!.open("p12-pass"), leaf)).toBe(true);
    if (way !== "open" || options.includes("-macalg"))
      expect(() => readKeystore(bytes, "other-pass")).toThrow(WrongPassword);
  }
  // What we write ourselves, with a name for Java.
  const made = await pfxOf({ certificate: leaf, chain: "", key: own.key }, "p12-pass", "upload");
  expect(readKeystore(made, "p12-pass").entries[0]).toMatchObject({ alias: "upload" });
  await writeFile(at("made.p12"), made);
  const java = await $`keytool -list -keystore ${at("made.p12")} -storepass p12-pass`.quiet();
  expect(java.stdout.toString()).toContain("upload");
}, 60_000);

test("a file in BER, whose parts have no length and whose strings come in pieces, is read too", async () => {
  const file = await readFile(at("mac.p12"));
  /** Writes the same again the way NSS does: a sequence ends with two zeros. */
  const loose = (bytes: Buffer): Buffer => {
    const parts: Buffer[] = [];
    for (let i = 0; i < bytes.length; ) {
      const tag = bytes[i]!;
      let length = bytes[i + 1]!;
      i += 2;
      if (length > 127) {
        const size = length & 127;
        length = bytes.readUIntBE(i, size);
        i += size;
      }
      const inner = bytes.subarray(i, (i += length));
      if (tag & 0x20) parts.push(Buffer.from([tag, 0x80]), loose(inner), Buffer.from([0, 0]));
      else if (tag === 4 && inner.length > 200) {
        const pieces = [inner.subarray(0, 100), inner.subarray(100, 200)].map((p) =>
          Buffer.concat([Buffer.from([4, p.length]), p]),
        );
        const rest = inner.subarray(200);
        const last = Buffer.concat([Buffer.from([4, 0x82, rest.length >> 8, rest.length & 255]), rest]);
        parts.push(Buffer.from([0x24, 0x80]), ...pieces, last, Buffer.from([0, 0]));
      } else {
        const head = length > 127 ? [tag, 0x82, length >> 8, length & 255] : [tag, length];
        parts.push(Buffer.from(head), inner);
      }
    }
    return Buffer.concat(parts);
  };
  expect(readKeystore(loose(file), "p12-pass").entries[0]!.certificate!.subject.unit).toBe("AB12CD34EF");
});

test("a provisioning profile tells its app, its team, its end and who may sign with it", async () => {
  const pem = await readFile(at("own.pem"), "utf8");
  const der = new X509Certificate(pem).raw.toString("base64");
  const list = (more: string, debug = false) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>AppIDName</key><string>Harbor &amp; Sons</string>
  <key>ApplicationIdentifierPrefix</key><array><string>AB12CD34EF</string></array>
  <key>CreationDate</key><date>2026-12-01T10:00:00Z</date>
  <key>Platform</key><array><string>iOS</string><string>xrOS</string></array>
  <key>IsXcodeManaged</key><false/>
  <key>DeveloperCertificates</key><array><data>
    ${der.match(/.{1,60}/g)!.join("\n    ")}
  </data></array>
  <key>Entitlements</key><dict>
    <key>application-identifier</key><string>AB12CD34EF.com.harborcoffee.shop</string>
    <key>keychain-access-groups</key><array/>
    <key>get-task-allow</key><${debug}/>
  </dict>
  <key>ExpirationDate</key><date>2027-12-01T10:00:00Z</date>
  <key>Name</key><string>Harbor &amp; Sons &#x2014; Store</string>
  ${more}
  <key>TeamIdentifier</key><array><string>AB12CD34EF</string></array>
  <key>TeamName</key><string>Harbor Coffee</string>
  <key>TimeToLive</key><integer>365</integer>
  <key>UUID</key><string>5f6a1c1e-0000-4000-8000-123456789abc</string>
</dict></plist>`;
  const signed = async (text: string) => {
    await writeFile(at("list.plist"), text);
    await $`openssl smime -sign -nodetach -binary -outform der -signer ${at("own.pem")} -inkey ${at("own.key")} -in ${at("list.plist")} -out ${at("app.mobileprovision")}`.quiet();
    return readProfile(await readFile(at("app.mobileprovision")));
  };
  const store = await signed(list(""));
  expect(store).toEqual({
    name: "Harbor & Sons — Store",
    uuid: "5f6a1c1e-0000-4000-8000-123456789abc",
    app: "com.harborcoffee.shop",
    team: { id: "AB12CD34EF", name: "Harbor Coffee" },
    kind: "app-store",
    devices: 0,
    udids: [],
    from: new Date("2026-12-01T10:00:00Z"),
    until: new Date("2027-12-01T10:00:00Z"),
    certificates: [new X509Certificate(pem).fingerprint256],
  });
  const devices = "<key>ProvisionedDevices</key><array><string>one</string><string>two</string></array>";
  expect(await signed(list(devices))).toMatchObject({ kind: "ad-hoc", devices: 2, udids: ["one", "two"] });
  expect(await signed(list(devices, true))).toMatchObject({ kind: "development" });
  expect(await signed(list("<key>ProvisionsAllDevices</key><true/>"))).toMatchObject({ kind: "enterprise" });
  for (const wrong of ["", "text", "<?xml?><plist><dict></plist>", "<?xml?><plist></plist>"])
    expect(() => readProfile(Buffer.from(wrong))).toThrow("This is not a provisioning profile.");
});
