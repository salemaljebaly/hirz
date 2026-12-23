import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createPublicKey, X509Certificate } from "node:crypto";
import { type Answer, type CertificateKey, certificateKeyNames, contract } from "@hirz/contracts";
import { certificateAuthorities, certificates as rows } from "@hirz/db";
import { $ } from "bun";
import { eq } from "drizzle-orm";
import { dueCertificates } from "../../apps/api/src/modules/certificates/due";
import { plant } from "../support/canaries";
import { at, type CertificateTests, certificateServer, lint, openssl, saved, started } from "../support/certificates";
import { refused } from "../support/server";

const { authorities, certificateProfiles, certificates } = contract;
type Full = Answer<typeof authorities.get>;
const newest = <T>({ versions }: { versions: T[] }) => versions[0]!;

describe("private authorities", () => {
  let { server, boss } = {} as CertificateTests;
  beforeAll(async () => {
    ({ server, boss } = await certificateServer());
  }, 60_000);
  afterAll(() => server.stop());
  const get = (authority: string) => boss.call(authorities.get, { ...at, authority });
  const make = (name: string, more: object) => boss.call(authorities.create, { ...at, body: { name, ...more } });
  const profile = (name: string, authority: string, more: object = {}) =>
    boss.call(certificateProfiles.create, { ...at, body: { name, authority, ...more } });
  const issue = async (body: object) => (await boss.call(certificates.create, { ...at, body })).certificate!;

  test("one step makes a root, an authority that signs, and a profile", async () => {
    const made = await started(boss, ["shop.internal"]);
    expect(made.root).toMatchObject({ kind: "root", state: "on", pathLength: 1, parent: null });
    expect(made.authority).toMatchObject({ kind: "intermediate", pathLength: 0, parent: { id: made.root.id } });
    const certificate = await issue({ names: ["API.shop.internal"] });
    expect(certificate).toMatchObject({
      name: "api.shop.internal",
      state: "good",
      hasKey: true,
      usages: ["server", "client"],
      profile: { name: "default" },
    });
    expect(await openssl(newest(certificate), "-purpose", "sslserver", "-verify_hostname", "api.shop.internal")).toBe(
      "OK",
    );
    expect(await openssl(newest(certificate), "-verify_hostname", "other.shop.internal")).toContain(
      "hostname mismatch",
    );
  });

  describe("OpenSSL and zlint accept", () => {
    const seen: string[] = [];
    test.each(certificateKeyNames)(
      "an authority and certificates with the key %s",
      async (keyKind: CertificateKey) => {
        const root = await make(`root ${keyKind}`, {
          kind: "root",
          keyKind,
          subject: { organization: "Shop", country: "LY" },
        });
        const middle = await make(`middle ${keyKind}`, { parent: root.id, keyKind, days: 900 });
        await profile(`all-${keyKind}`, middle.id, {
          keyKinds: [keyKind],
          usages: ["server", "client", "code", "email", "time"],
          wildcards: true,
        });
        const wishes = [
          { names: ["shop.example", "*.shop.example", "10.1.2.3", "2001:db8::1"], usages: ["server", "client"] },
          { names: ["someone@shop.example"], usages: ["email", "client"] },
          { names: ["spiffe://shop.example/pay"], usages: ["client"] },
          { commonName: "Shop software", usages: ["code"] },
          { commonName: "Shop time", usages: ["time"] },
          { names: [`${"a".repeat(60)}.${"b".repeat(60)}.example`], usages: ["server"] },
        ];
        const all: { certificate: string | null; chain: string; serial: string | null }[] = [
          newest(root),
          newest(middle),
        ];
        for (const wish of wishes) all.push(newest(await issue({ profile: `all-${keyKind}`, ...wish })));
        for (const one of all) {
          expect(await openssl({ ...one, chain: one.chain || one.certificate! })).toBe("OK");
          expect(await lint(one.certificate!)).toEqual([]);
          seen.push(one.serial!);
        }
        expect(new X509Certificate(all[2]!.certificate!).publicKey.asymmetricKeyType).toBe(
          keyKind.startsWith("rsa") ? "rsa" : keyKind.startsWith("ecdsa") ? "ec" : "ed25519",
        );
      },
      60_000,
    );
    test("and no number was given twice", () => {
      expect(seen).toHaveLength(8 * certificateKeyNames.length);
      expect(new Set(seen).size).toBe(seen.length);
    });
  });

  describe("path length", () => {
    let chain: Full[];
    beforeAll(async () => {
      const root = await make("deep root", { kind: "root", pathLength: 2 });
      const one = await make("deep one", { parent: root.id, pathLength: 1 });
      const two = await make("deep two", { parent: one.id, pathLength: 0 });
      chain = [root, one, two];
    });
    test("is written down and kept, all the way down", async () => {
      expect(await openssl(newest(chain[2]!))).toBe("OK");
      const { message } = await refused(make("deep three", { parent: chain[2]!.id }));
      expect(message).toContain("may only sign certificates");
      expect((await refused(make("wide", { parent: chain[1]!.id, pathLength: 1 }))).message).toContain(
        "allows 0 at most",
      );
      expect((await refused(make("any", { parent: chain[0]!.id, pathLength: null }))).message).toContain("at most");
    });
    test("counts for OpenSSL too, for an authority that was signed anyway", async () => {
      const { Authority, newPair } = await import("@hirz/certificates");
      // With the key of the last one in hand, outside of this server.
      const root = await Authority.make("Root", "ecdsa-p256", 10, { pathLength: 0 });
      const pair = await newPair("ecdsa-p256");
      const below = Authority.read({
        key: pair.key,
        certificate: root.signAuthority({ name: "Below", key: pair.publicKey, days: 5 }),
      });
      const third = await newPair("ecdsa-p256");
      const more = below.signAuthority({ name: "Too deep", key: third.publicKey, days: 5 });
      const leaf = Authority.read({ key: third.key, certificate: more }).sign({
        name: "a.test",
        names: ["a.test"],
        for: "server",
        key: createPublicKey(pair.key),
        days: 1,
      });
      expect(await openssl({ certificate: leaf, chain: more + below.certificate + root.certificate })).toContain(
        "path length constraint exceeded",
      );
    });
  });

  describe("name limits", () => {
    let root: Full;
    let middle: Full;
    beforeAll(async () => {
      root = await make("narrow root", {
        kind: "root",
        permitted: ["shop.internal", "10.0.0.0/8", "@shop.example"],
        excluded: ["secret.shop.internal"],
      });
      middle = await make("narrow middle", { parent: root.id, permitted: ["pay.shop.internal", "10.1.0.0/16"] });
      await profile("narrow", middle.id, { wildcards: true });
    });
    test("stand in the certificate, and nobody below gets more", async () => {
      const text = await $`openssl x509 -in ${saved("root.pem", newest(root).certificate!)} -noout -text`.text();
      expect(text).toMatch(/Name Constraints: critical[\s\S]*DNS:shop.internal[\s\S]*IP:10.0.0.0\/255.0.0.0/);
      for (const permitted of [["internal"], ["other.test"], ["10.0.0.0/7"], ["@other.example"]])
        expect((await refused(make("wider", { parent: root.id, permitted }))).message).toContain(
          "may not sign for all",
        );
      expect((await refused(profile("wider", middle.id, { permitted: ["shop.internal"] }))).code).toBe(
        "invalid_request",
      );
    });
    test("are kept by OpenSSL and by us, at every step of the way", async () => {
      const good = await issue({ profile: "narrow", names: ["a.pay.shop.internal", "10.1.2.3"] });
      expect(await openssl(newest(good))).toBe("OK");
      const refusedNames = [
        ["b.shop.internal", "narrow middle"],
        ["pay.shop.internal.evil.test", "narrow middle"],
        ["notpay.shop.internal", "narrow middle"],
        ["10.2.0.1", "narrow middle"],
        ["2001:db8::1", "narrow middle"],
        ["a@shop.example", "narrow middle"],
      ];
      for (const [name, by] of refusedNames) {
        const { message } = await refused(issue({ profile: "narrow", names: ["pay.shop.internal", name] }));
        expect(message).toEndWith(`${by} may not sign for ${name}.`);
      }
      // Programs that read only the common name must not be fooled either.
      expect(
        (await refused(issue({ profile: "narrow", names: ["pay.shop.internal"], commonName: "evil.test" }))).message,
      ).toContain("evil.test");
      expect((await refused(issue({ profile: "narrow", commonName: "The bank" }))).message).toContain("The bank");
    });
  });

  test("an authority of another system can stand above one of ours", async () => {
    const waiting = await make("under openssl", { kind: "outside", keyKind: "ecdsa-p256" });
    expect(waiting.state).toBe("waiting");
    const { request } = newest(waiting);
    const [key, own] = [saved("key.pem", ""), saved("own.pem", "")];
    await $`openssl req -x509 -newkey rsa:2048 -nodes -keyout ${key} -out ${own} -days 100 -addext keyUsage=critical,keyCertSign,cRLSign -subj /CN=Old`.quiet();
    const rules = saved(
      "rules",
      "basicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid\nnameConstraints=critical,permitted;DNS:old.test\n",
    );
    const signed =
      await $`openssl x509 -req -in ${saved("request.pem", request!)} -CA ${own} -CAkey ${key} -days 90 -extfile ${rules}`
        .quiet()
        .text();
    const root = await Bun.file(own).text();
    const install = (certificate: string) =>
      boss.call(authorities.install, { ...at, authority: waiting.id, body: { certificate } });
    expect((await refused(install(root))).message).toContain("not for a request");
    expect((await refused(install(signed + newest(await get("deep root")).certificate))).message).toContain(
      "did not sign",
    );
    const now = await install(signed + root);
    expect(now).toMatchObject({ state: "on", permitted: ["old.test"], pathLength: 0 });
    await profile("old", now.id);
    const certificate = await issue({ profile: "old", names: ["a.old.test"] });
    expect(await openssl(newest(certificate))).toBe("OK");
    expect((await refused(issue({ profile: "old", names: ["a.new.test"] }))).message).toContain("a.new.test");
  });

  test("an authority can be brought along with its key", async () => {
    const [key, own] = [saved("key.pem", ""), saved("own.pem", "")];
    await $`openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:secp384r1 -nodes -keyout ${key} -out ${own} -days 100 -addext keyUsage=critical,keyCertSign,cRLSign -subj "/O=Shop/CN=Brought"`.quiet();
    const [certificate, pem] = [await Bun.file(own).text(), plant(await Bun.file(key).text())];
    const other = await $`openssl genpkey -algorithm ed25519`.quiet().text();
    const bring = (body: { certificate: string; key: string }) =>
      boss.call(authorities.import, { ...at, body: { name: "brought", ...body } });
    expect((await refused(bring({ certificate, key: other }))).message).toContain("does not belong");
    const made = await bring({ certificate, key: pem });
    expect(made).toMatchObject({ kind: "root", keyKind: "ecdsa-p384", subject: { organization: "Shop" } });
    await profile("brought", made.id);
    expect(await openssl(newest(await issue({ profile: "brought", names: ["a.test"] })))).toBe("OK");
  });

  describe("renewal", () => {
    test("with the same key, what was signed before goes on under the new certificate", async () => {
      const root = await make("same key", { kind: "root" });
      await profile("same-key", root.id);
      const before = newest(await issue({ profile: "same-key", names: ["a.test"] }));
      const again = await boss.call(authorities.renew, { ...at, authority: root.id, body: { newKey: false } });
      expect(again.version).toBe(2);
      expect(newest(again).fingerprint).not.toBe(newest(root).fingerprint);
      expect(await openssl({ ...before, chain: newest(again).certificate! })).toBe("OK");
    });
    test("with a new key, both work until the old one ends", async () => {
      const root = await make("new key", { kind: "root" });
      const middle = await make("new key middle", { parent: root.id });
      await profile("new-key", middle.id);
      const before = newest(await issue({ profile: "new-key", names: ["a.test"] }));
      const next = await boss.call(authorities.renew, { ...at, authority: middle.id, body: {} });
      const after = newest(await issue({ profile: "new-key", names: ["b.test"] }));
      expect(await openssl(before)).toBe("OK");
      expect(await openssl(after)).toBe("OK");
      expect(await openssl({ ...before, chain: after.chain })).not.toBe("OK");
      expect(next.versions.map(({ revocations }) => revocations)).toHaveLength(2);
      expect(next.versions[0]!.revocations).not.toBe(next.versions[1]!.revocations);
    });
    test("happens by itself, for authorities and for certificates, when a third of the time is left", async () => {
      const { services } = server;
      const root = await make("by itself", { kind: "root" });
      const middle = await make("by itself middle", { parent: root.id, days: 90 });
      expect(Date.parse(middle.nextRenewalAt!) - Date.now()).toBeWithin(59 * 86_400_000, 61 * 86_400_000);
      await profile("by-itself", middle.id, { days: 9, maxDays: 9 });
      const one = await issue({ profile: "by-itself", names: ["a.test"] });
      expect(Date.parse(one.nextTryAt!) - Date.now()).toBeWithin(5.9 * 86_400_000, 6.1 * 86_400_000);
      await dueCertificates(services);
      expect((await boss.call(certificates.get, { ...at, certificate: one.id })).version).toBe(1);

      const past = new Date(Date.now() - 1000);
      await services.system.update(rows).set({ nextTryAt: past }).where(eq(rows.id, one.id));
      await services.system
        .update(certificateAuthorities)
        .set({ nextRenewalAt: past })
        .where(eq(certificateAuthorities.id, middle.id));
      // Two workers at the same instant make one new certificate.
      await Promise.all([dueCertificates(services), dueCertificates(services)]);
      const now = await boss.call(certificates.get, { ...at, certificate: one.id });
      expect(now).toMatchObject({ version: 2, state: "good", problem: null });
      expect((await get(middle.id)).version).toBe(2);
      expect(await openssl(now.versions[0]!)).toBe("OK");
      expect(await openssl(now.versions[1]!)).toBe("OK");
      expect(now.versions[0]!.certificate).not.toBe(now.versions[1]!.certificate);
    });
    test("that fails says why, tries again, and tells once", async () => {
      const { services } = server;
      const root = await make("turned off", { kind: "root" });
      await profile("turned-off", root.id);
      const one = await issue({ profile: "turned-off", names: ["a.test"] });
      await boss.call(authorities.update, { ...at, authority: root.id, body: { state: "off" } });
      const try_ = async () => {
        await services.system
          .update(rows)
          .set({ nextTryAt: new Date(0) })
          .where(eq(rows.id, one.id));
        await dueCertificates(services);
        return boss.call(certificates.get, { ...at, certificate: one.id });
      };
      await try_();
      const now = await try_();
      expect(now).toMatchObject({ version: 1, problem: "The authority turned off is turned off." });
      expect(Date.parse(now.nextTryAt!)).toBeGreaterThan(Date.now() + 60_000);
      const { items } = await boss.call(contract.events.list, { ...at, query: { limit: 200 } });
      expect(items.filter(({ kind, data }) => kind === "certificate.failed" && data.id === one.id)).toHaveLength(1);
      await boss.call(authorities.update, { ...at, authority: root.id, body: { state: "on" } });
      expect(await try_()).toMatchObject({ version: 2, problem: null });
    });
  });

  test("the private key leaves only with the right for it, in every form that programs want", async () => {
    const one = await issue({ profile: "deep", names: [] }).catch(() => undefined);
    expect(one).toBeUndefined();
    await profile("files", (await get("deep two")).id);
    const { id } = await issue({ profile: "files", names: ["files.test"], keyKind: "rsa-3072" });
    const files = await boss.call(certificates.files, { ...at, certificate: id, body: { password: "a-password-1" } });
    const pfx = saved("all.pfx", Buffer.from(files.pfx!, "base64"));
    const opened = await $`openssl pkcs12 -in ${pfx} -passin pass:a-password-1 -nodes`.quiet().text();
    expect(opened.match(/BEGIN CERTIFICATE/g)).toHaveLength(4);
    // A server sends itself and those between, a client has the root.
    expect(files.chain.match(/BEGIN CERTIFICATE/g)).toHaveLength(2);
    const [own, key, root] = [
      saved("own.pem", files.certificate + files.chain),
      saved("key.pem", files.key!),
      files.root!,
    ];
    using listening = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      tls: { cert: await Bun.file(own).text(), key: await Bun.file(key).text() },
      fetch: () => new Response("hello"),
    });
    const said =
      await $`curl -sS --cacert ${saved("root.pem", root)} --resolve files.test:${listening.port}:127.0.0.1 https://files.test:${listening.port}/`
        .env({ PATH: process.env.PATH!, no_proxy: "*" })
        .text();
    expect(said).toBe("hello");
  });

  test("an authority goes only when nobody needs it", async () => {
    const drop = (authority: string) => boss.call(authorities.delete, { ...at, authority });
    expect((await refused(drop("deep root"))).message).toContain("below it");
    expect((await refused(drop("deep two"))).message).toContain("profile files");
    const { id } = await make("nobody", { kind: "root" });
    await drop(id);
    expect((await refused(get(id))).code).toBe("not_found");
  });
});
