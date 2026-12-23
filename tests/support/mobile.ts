import { X509Certificate } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Authority, newPair, pfxOf } from "@hirz/certificates";
import { $ } from "bun";

/** Signing files the way keytool and Apple make them. Nobody trusts them, and nothing of Apple is in them. */
export async function mobileFiles() {
  const folder = await mkdtemp(join(tmpdir(), "hirz-mobile-"));
  const at = (name: string) => join(folder, name);
  const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
  const root = await Authority.make("Test authority of a phone maker", "rsa-2048", 4000);
  await Promise.all([writeFile(at("signer.pem"), root.certificate), writeFile(at("signer.key"), root.key)]);
  return {
    folder,
    root,
    remove: () => rm(folder, { recursive: true, force: true }),
    /** With `keyPassword` it is the older format, where the key can have a password of its own. */
    async keystore(name: string, password: string, alias: string, keyPassword?: string) {
      const old = keyPassword ? ["-storetype", "JKS", "-keypass", keyPassword] : [];
      await $`keytool -genkeypair -keystore ${at(name)} -storepass ${password} -alias ${alias} ${old} -keyalg RSA -keysize 2048 -validity 10000 -dname ${"CN=Harbor Coffee"}`.quiet();
      return { name, data: base64(await readFile(at(name))) };
    },
    async certificate(team: string, days: number, password: string, kind = "Distribution") {
      const { key, publicKey } = await newPair("rsa-2048");
      const name = { commonName: `Apple ${kind}: Harbor Coffee (${team})`, unit: team, organization: "Harbor Coffee" };
      const pem = root.sign({ name, key: publicKey, days, for: "code" });
      const bytes = await pfxOf({ certificate: pem, chain: root.certificate, key }, password, name.commonName);
      return {
        pem,
        key,
        name: name.commonName,
        fingerprint: new X509Certificate(pem).fingerprint256,
        file: { name: `${kind.toLowerCase()}.p12`, data: base64(bytes) },
      };
    },
    async profile(
      app: string,
      team: string,
      days: number,
      { pem }: { pem: string },
      devices: number | string[] = 0,
      name = `${app} profile`,
    ) {
      const uuid = crypto.randomUUID();
      const udids = typeof devices === "number" ? Array<string>(devices).fill("00008110-0001") : devices;
      const list = `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
<key>CreationDate</key><date>${new Date().toISOString().slice(0, 19)}Z</date>
<key>DeveloperCertificates</key><array><data>${new X509Certificate(pem).raw.toString("base64")}</data></array>
<key>Entitlements</key><dict><key>application-identifier</key><string>${team}.${app}</string></dict>
<key>ExpirationDate</key><date>${new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 19)}Z</date>
<key>Name</key><string>${name}</string>
${udids.length ? `<key>ProvisionedDevices</key><array>${udids.map((one) => `<string>${one}</string>`).join("")}</array>` : ""}
<key>TeamIdentifier</key><array><string>${team}</string></array><key>TeamName</key><string>Harbor Coffee</string>
<key>UUID</key><string>${uuid}</string></dict></plist>`;
      const from = at(crypto.randomUUID());
      await writeFile(`${from}.plist`, list);
      // Apple signs it, and not the team whose certificate is in it.
      await $`openssl smime -sign -nodetach -binary -outform der -signer ${at("signer.pem")} -inkey ${at("signer.key")} -in ${from}.plist -out ${from}.mobileprovision`.quiet();
      return {
        uuid,
        name,
        file: { name: `${app}.mobileprovision`, data: base64(await readFile(`${from}.mobileprovision`)) },
      };
    },
    async storeKey(id: string) {
      const { key } = await newPair("ecdsa-p256");
      return { name: `AuthKey_${id}.p8`, data: base64(Buffer.from(key)) };
    },
    async playAccount(account: string) {
      const { key } = await newPair("rsa-2048");
      const text = JSON.stringify({ type: "service_account", client_email: account, private_key: key });
      return { name: "play.json", data: base64(Buffer.from(text)) };
    },
  };
}
