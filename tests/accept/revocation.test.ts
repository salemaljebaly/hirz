import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { authorityVersions } from "@hirz/db";
import { $ } from "bun";
import { eq } from "drizzle-orm";
import { dueCertificates } from "../../apps/api/src/modules/certificates/due";
import {
  at,
  type CertificateTests,
  certificateServer,
  ocsp,
  openssl,
  pems,
  saved,
  started,
} from "../support/certificates";
import { refused } from "../support/server";

const { authorities, certificateProfiles, certificates } = contract;

describe("revocation", () => {
  let { server, boss } = {} as CertificateTests;
  let ids: { root: string; authority: string };
  beforeAll(async () => {
    ({ server, boss } = await certificateServer());
    const made = await started(boss);
    ids = { root: made.root.id, authority: made.authority.id };
  }, 60_000);
  afterAll(() => server.stop());
  const issue = async (name: string, profile = "default") =>
    (await boss.call(certificates.create, { ...at, body: { names: [name], profile } })).certificate!;
  const revoke = (certificate: string, body: object = {}) =>
    boss.call(certificates.revoke, { ...at, certificate, body });
  const listOf = async (certificate: string) => {
    const text = await $`openssl x509 -in ${saved("own.pem", certificate)} -noout -ext crlDistributionPoints`.text();
    return /URI:(\S+)/.exec(text)![1]!;
  };
  /** The whole way up, with the list that each certificate names. */
  const byList = async (one: { certificate: string | null; chain: string }) => {
    const lists: string[] = [];
    for (const certificate of [one.certificate!, ...pems(one.chain).slice(0, -1)]) {
      const file = saved("list.crl", new Uint8Array(await (await fetch(await listOf(certificate))).arrayBuffer()));
      lists.push(await $`openssl crl -inform DER -in ${file}`.text());
    }
    return openssl(one, "-crl_check_all", "-CRLfile", saved("lists.pem", lists.join("")));
  };

  test.each(["ecdsa-p256", "rsa-2048", "ed25519"] as const)(
    "OpenSSL sees a certificate as revoked at once, both ways, for an authority with %s",
    async (keyKind) => {
      const root = await boss.call(authorities.create, {
        ...at,
        body: { name: `r-${keyKind}`, kind: "root", keyKind },
      });
      await boss.call(certificateProfiles.create, { ...at, body: { name: `p-${keyKind}`, authority: root.id } });
      const [good, bad] = [await issue("good.test", `p-${keyKind}`), await issue("bad.test", `p-${keyKind}`)];
      const [one, two] = [good.versions[0]!, bad.versions[0]!];
      for (const it of [one, two]) {
        expect(await byList(it)).toBe("OK");
        expect(await ocsp(it)).toMatch(/: good[\s\S]*verify OK/);
      }
      const started_ = Date.now();
      const now = await revoke(bad.id, { reason: "keyCompromise" });
      expect(now).toMatchObject({
        state: "revoked",
        nextTryAt: null,
        versions: [{ state: "revoked", reason: "keyCompromise" }],
      });
      expect(await byList(two)).toContain("certificate revoked");
      expect(await ocsp(two)).toMatch(/: revoked[\s\S]*Reason: keyCompromise/);
      expect(Date.now() - started_).toBeLessThan(60_000);
      expect(await byList(one)).toBe("OK");
      expect(await ocsp(one)).toContain(": good");
    },
  );

  test("only the version that was named, or every one that is still good", async () => {
    const one = await issue("many.test");
    await boss.call(certificates.renew, { ...at, certificate: one.id, body: {} });
    const first = await revoke(one.id, { version: 1, reason: "superseded" });
    expect(first).toMatchObject({ state: "good", versions: [{ state: "on" }, { state: "revoked" }] });
    expect(await byList(first.versions[0]!)).toBe("OK");
    expect(await byList(first.versions[1]!)).toContain("revoked");
    expect((await refused(revoke(one.id, { version: 1 }))).code).toBe("conflict");
    expect(await revoke(one.id)).toMatchObject({
      state: "revoked",
      versions: [{ state: "revoked" }, { state: "revoked" }],
    });
    // It is not renewed by itself any more, and stays known until its time is over.
    expect((await refused(boss.call(certificates.delete, { ...at, certificate: one.id }))).code).toBe("in_use");
  });

  test("an authority below another one, with everything that it signed", async () => {
    const { id } = await boss.call(authorities.create, { ...at, body: { name: "lost", parent: ids.root } });
    await boss.call(certificateProfiles.create, { ...at, body: { name: "lost", authority: id } });
    const leaf = (await issue("lost.test", "lost")).versions[0]!;
    expect(await byList(leaf)).toBe("OK");
    const now = await boss.call(authorities.revoke, {
      ...at,
      authority: id,
      body: { version: 1, reason: "keyCompromise" },
    });
    expect(now.versions[0]).toMatchObject({ state: "revoked" });
    expect(await byList(leaf)).toContain("certificate revoked");
    const own = { certificate: now.versions[0]!.certificate, chain: now.versions[0]!.chain };
    expect(await ocsp(own)).toContain(": revoked");
    expect((await refused(issue("more.test", "lost"))).message).toContain("was revoked");
    // With a new key it goes on, and what the old key signed stays revoked.
    await boss.call(authorities.renew, { ...at, authority: id, body: {} });
    expect(await byList((await issue("more.test", "lost")).versions[0]!)).toBe("OK");
    expect(await byList(leaf)).toContain("certificate revoked");
    expect(
      (await refused(boss.call(authorities.revoke, { ...at, authority: ids.root, body: { version: 1 } }))).message,
    ).toContain("Nobody stands above a root");
  });

  test("each new list has a higher number, also when many are revoked at the same instant", async () => {
    const all = await Promise.all(Array.from({ length: 12 }, (_, i) => issue(`n${i}.test`)));
    const url = await listOf(all[0]!.versions[0]!.certificate!);
    const read = async () => {
      const response = await fetch(url);
      expect(response.headers.get("content-type")).toBe("application/pkix-crl");
      const file = saved("list.crl", new Uint8Array(await response.arrayBuffer()));
      const text = await $`openssl crl -inform DER -in ${file} -noout -text`.text();
      return {
        number: Number(/CRL Number: \n\s+(\d+)/.exec(text)![1]),
        serials: text.match(/Serial Number: (\w+)/g) ?? [],
      };
    };
    const before = await read();
    await Promise.all(all.map(({ id }) => revoke(id)));
    const after = await read();
    expect(after.number).toBe(before.number + 12);
    expect(after.serials.length).toBe(before.serials.length + 12);
  });

  test("a list is signed again long before it ends", async () => {
    const { system } = server.services;
    const own = eq(authorityVersions.authorityId, ids.authority);
    const [before] = await system.select().from(authorityVersions).where(own);
    await dueCertificates(server.services);
    const same = await system.select().from(authorityVersions).where(own);
    expect(same[0]!.listNumber).toBe(before!.listNumber);
    await system
      .update(authorityVersions)
      .set({ listEndsAt: new Date(Date.now() + 20 * 3_600_000) })
      .where(own);
    await dueCertificates(server.services);
    const [after] = await system.select().from(authorityVersions).where(own);
    expect(after!.listNumber).toBe(before!.listNumber + 1);
    expect(after!.listEndsAt!.getTime()).toBeGreaterThan(Date.now() + 47 * 3_600_000);
  });

  test("OCSP: a number that nobody signed is unknown, nonsense is told so, and an address works as well", async () => {
    const one = (await issue("asked.test")).versions[0]!;
    const [issuer, own] = [saved("issuer.pem", pems(one.chain)[0]!), saved("own.pem", one.certificate!)];
    const url = (await $`openssl x509 -in ${own} -noout -ocsp_uri`.text()).trim();
    const root = saved("root.pem", pems(one.chain).at(-1)!);
    const unknown = await $`openssl ocsp -issuer ${issuer} -serial 0x1234 -url ${url} -CAfile ${root}`
      .nothrow()
      .quiet();
    expect(unknown.stdout.toString()).toContain("0x1234: unknown");
    const nonsense = await fetch(url, { method: "POST", body: "hello" });
    expect(Buffer.from(await nonsense.arrayBuffer()).toString("hex")).toBe("30030a0101");
    for (const odd of ["%25zz", "%25", "a%2"]) expect((await fetch(`${url}/${odd}`)).status).toBeLessThan(500);
    const question = saved("question", "");
    await $`openssl ocsp -sha256 -issuer ${issuer} -cert ${own} -no_nonce -reqout ${question}`.quiet();
    const text = Buffer.from(await Bun.file(question).arrayBuffer()).toString("base64");
    const answer = await fetch(`${url}/${encodeURIComponent(text)}`);
    expect(answer.headers.get("cache-control")).toContain("max-age");
    const file = saved("answer", new Uint8Array(await answer.arrayBuffer()));
    const said = await $`openssl ocsp -respin ${file} -sha256 -issuer ${issuer} -cert ${own} -no_nonce -CAfile ${root}`
      .nothrow()
      .quiet();
    expect(said.stdout.toString()).toContain(": good");
    expect(
      (
        await fetch(url.replace(/\/pki\/[^/]+/, `/pki/${crypto.randomUUID()}`), {
          method: "POST",
          body: Buffer.from(text, "base64"),
        })
      ).status,
    ).toBe(404);
  });

  test("a certificate leads to the one who signed it", async () => {
    const one = (await issue("where.test")).versions[0]!;
    const text = await $`openssl x509 -in ${saved("own.pem", one.certificate!)} -noout -ext authorityInfoAccess`.text();
    const url = /CA Issuers - URI:(\S+)/.exec(text)![1]!;
    const file = saved("ca.cer", new Uint8Array(await (await fetch(url)).arrayBuffer()));
    expect(await $`openssl x509 -inform DER -in ${file}`.text()).toBe(pems(one.chain)[0]!);
  });
});
