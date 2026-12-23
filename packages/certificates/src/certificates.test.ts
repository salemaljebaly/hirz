import { expect, test } from "bun:test";
import { createPublicKey } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import { Authority, newPair, outside, pemOf, pfxOf, readCertificate, revocationList, writeRequest } from ".";

const setUp = async () => {
  const folder = await mkdtemp(join(tmpdir(), "hirz-certificates-"));
  const root = await Authority.make("Test root", "ecdsa-p384", 100, { pathLength: 1 });
  const pair = await newPair("ecdsa-p256");
  const middle = Authority.read({
    key: pair.key,
    certificate: root.signAuthority({ name: "Test middle", key: createPublicKey(pair.key), days: 90, pathLength: 0 }),
  });
  const own = await newPair("rsa-3072");
  const leaf = middle.sign({ name: "a.test", names: ["a.test"], for: "server", key: own.publicKey, days: 30 });
  const put = async (name: string, content: string | Uint8Array) => {
    await writeFile(join(folder, name), content);
    return join(folder, name);
  };
  return { root, middle, leaf, own, put };
};

test("OpenSSL reads the list of what was taken back, and refuses the certificate on it", async () => {
  const { root, middle, leaf, put } = await setUp();
  const { serial } = readCertificate(leaf);
  const until = new Date(Date.now() + 86_400_000);
  const list = (of: Authority, revoked: string[]) =>
    pemOf(
      "X509 CRL",
      revocationList(of, {
        number: 200,
        revoked: revoked.map((one) => ({ serial: one, at: new Date(), reason: "keyCompromise" as const })),
        until,
      }),
    );
  const [ca, chain, own] = [
    await put("root.pem", root.certificate),
    await put("middle.pem", middle.certificate),
    await put("leaf.pem", leaf),
  ];
  const check = async (revoked: string[]) => {
    const lists = await put("lists.pem", list(root, []) + list(middle, revoked));
    return $`openssl verify -x509_strict -crl_check_all -CRLfile ${lists} -CAfile ${ca} -untrusted ${chain} ${own}`
      .nothrow()
      .quiet();
  };
  expect((await check([])).stdout.toString()).toContain("OK");
  const refused = await check([serial]);
  expect(refused.exitCode).not.toBe(0);
  expect(refused.stderr.toString()).toContain("certificate revoked");
});

test("OpenSSL and Java open the file with key and chain, and only with its password", async () => {
  const { middle, root, leaf, own, put } = await setUp();
  const password = "Pass كلمة 1";
  const file = await put(
    "all.pfx",
    await pfxOf({ certificate: leaf, chain: middle.certificate + root.certificate, key: own.key }, password),
  );
  const opened = await $`openssl pkcs12 -in ${file} -passin pass:${password} -nodes`.quiet();
  expect(opened.stdout.toString().match(/BEGIN CERTIFICATE/g)).toHaveLength(3);
  expect(opened.stdout.toString()).toContain("BEGIN PRIVATE KEY");
  expect((await $`openssl pkcs12 -in ${file} -passin pass:wrong -nodes`.nothrow().quiet()).exitCode).not.toBe(0);
  const plain = await put(
    "plain.pfx",
    await pfxOf({ certificate: leaf, chain: middle.certificate, key: own.key }, "only-letters-1"),
  );
  const java = await $`keytool -list -v -storetype PKCS12 -keystore ${plain} -storepass only-letters-1`.quiet();
  expect(java.stdout.toString()).toContain("PrivateKeyEntry");
  expect(java.stdout.toString()).toContain("Certificate chain length: 2");
}, 30_000);

test("names outside the limits are found, also those that a star would reach", () => {
  const limits = { permitted: ["shop.internal", "10.0.0.0/8"], excluded: ["secret.shop.internal"] };
  const refused = ["other.test", "secret.shop.internal", "a.secret.shop.internal", "*.shop.internal", "11.0.0.1"];
  expect(outside(["shop.internal", "a.shop.internal", "10.1.2.3", ...refused], limits)).toEqual(refused);
});

test("a certificate says which names its authority may sign, and a request is accepted by OpenSSL", async () => {
  const { put } = await setUp();
  const limits = { permitted: ["shop.internal", "10.0.0.0/8", "@example.com"], excluded: ["secret.shop.internal"] };
  const root = await Authority.make("Limited", "ed25519", 10, { pathLength: 3, limits });
  expect(readCertificate(root.certificate).authority).toEqual({ pathLength: 3, ...limits });
  const { key } = await newPair("ecdsa-p384");
  const request = await put("request.pem", writeRequest(key, { commonName: "Below" }, { authority: true }));
  const seen = await $`openssl req -in ${request} -noout -verify -text`.quiet();
  expect(seen.stderr.toString() + seen.stdout.toString()).toMatch(/verify OK[\s\S]*CA:TRUE/);
});
