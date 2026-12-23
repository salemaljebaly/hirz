import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { newPair, writeRequest } from "@hirz/certificates";
import { type BodyInput, contract } from "@hirz/contracts";
import { certificates as rows } from "@hirz/db";
import { eq } from "drizzle-orm";
import { dueCertificates } from "../../apps/api/src/modules/certificates/due";
import { at, type CertificateTests, certificateServer, openssl, saved, started } from "../support/certificates";
import { type Client, join, refused } from "../support/server";

const { authorities, certificateProfiles, certificates, projects, requests } = contract;
type Wish = BodyInput<typeof certificates.create>;

describe("what a profile says", () => {
  let { server, boss } = {} as CertificateTests;
  let authority: string;
  beforeAll(async () => {
    ({ server, boss } = await certificateServer());
    authority = (await started(boss)).authority.id;
    await boss.call(certificateProfiles.create, {
      ...at,
      body: {
        name: "narrow",
        authority,
        permitted: ["shop.internal", "10.0.0.0/8"],
        excluded: ["admin.shop.internal"],
        keyKinds: ["ecdsa-p256", "rsa-3072"],
        usages: ["server"],
        days: 30,
        maxDays: 60,
        renewDays: 10,
      },
    });
  }, 60_000);
  afterAll(() => server.stop());
  const issue = (body: Partial<Wish>, who: Client = boss) =>
    who.call(certificates.create, { ...at, body: { profile: "narrow", names: ["a.shop.internal"], ...body } });

  /** What nobody may get, and the word that says why. */
  const refusals: [string, Partial<Wish>, string][] = [
    ["a name outside", { names: ["a.shop.internal", "a.other.test"] }, "a.other.test"],
    ["a name that only looks right", { names: ["shop.internal.evil.test"] }, "shop.internal.evil.test"],
    ["a name that is excluded", { names: ["x.admin.shop.internal"] }, "x.admin.shop.internal"],
    ["an address outside", { names: ["192.168.1.1"] }, "192.168.1.1"],
    ["a name with a star", { names: ["*.shop.internal"] }, "star"],
    ["another common name", { commonName: "www.bank.test" }, "www.bank.test"],
    ["a common name in words", { commonName: "The bank" }, "The bank"],
    ["too many days", { days: 61 }, "60 days"],
    ["another key", { keyKind: "rsa-2048" }, "rsa-2048"],
    ["another use", { usages: ["server", "code"] }, "code"],
    ["no name at all", { names: [] }, "which names"],
    ["something that is no name", { names: ["a b.shop.internal"] }, "not a name"],
  ];
  test.each(refusals)("%s is refused", async (_, wish, why) => {
    const error = await refused(issue(wish));
    expect(error).toMatchObject({ status: 400, code: "invalid_request", details: { profile: "narrow" } });
    expect(error.message).toContain(why);
  });
  test.each(refusals.filter(([, { days }]) => !days))(
    "%s is refused in a request that was made elsewhere, too",
    async (_, wish) => {
      const { key } = await newPair(wish.keyKind ?? "ecdsa-p256");
      const names = wish.names ?? ["a.shop.internal"];
      // Another program writes whatever it likes.
      const write = () => writeRequest(key, { commonName: wish.commonName }, { names });
      if (names.some((name) => name.includes(" "))) return;
      await refused(issue({ names: [], request: write(), ...(wish.usages && { usages: wish.usages }) }));
    },
  );
  test("nothing was issued on the way", async () => {
    expect((await boss.call(certificates.list, { ...at })).items).toEqual([]);
  });
  test("what is left out comes from the profile", async () => {
    const { certificate } = await issue({ names: ["b.shop.internal", "10.9.8.7", "b.shop.internal"] });
    expect(certificate).toMatchObject({
      names: ["b.shop.internal", "10.9.8.7"],
      usages: ["server"],
      keyKind: "ecdsa-p256",
      renewDays: 10,
    });
    const life = Date.parse(certificate!.endsAt!) - Date.now();
    expect(Math.round(life / 86_400_000)).toBe(30);
  });
  test("a request keeps its own key, and that key never comes here", async () => {
    const { key } = await newPair("rsa-3072");
    const request = writeRequest(
      key,
      { commonName: "c.shop.internal", organization: "Evil Ltd" },
      { names: ["c.shop.internal"] },
    );
    const { certificate } = await issue({ names: [], request });
    // Only the names are taken over. Nobody has checked the rest.
    expect(certificate).toMatchObject({
      hasKey: false,
      keyKind: "rsa-3072",
      nextTryAt: null,
      subject: { commonName: "c.shop.internal" },
    });
    expect(certificate!.subject.organization).toBeUndefined();
    expect(await openssl(certificate!.versions[0]!)).toBe("OK");
    const { key: none } = await boss.call(certificates.files, { ...at, certificate: certificate!.id, body: {} });
    expect(none).toBeNull();
    expect(
      (await refused(boss.call(certificates.renew, { ...at, certificate: certificate!.id, body: {} }))).message,
    ).toContain("request");
    const again = await boss.call(certificates.renew, { ...at, certificate: certificate!.id, body: { request } });
    expect(again.certificate).toMatchObject({ version: 2, id: certificate!.id });
    const other = writeRequest(key, { commonName: "c.other.test" }, { names: ["c.other.test"] });
    const same = await boss.call(certificates.renew, { ...at, certificate: certificate!.id, body: { request: other } });
    // A renewal is for the names that it always had.
    expect(same.certificate!.names).toEqual(["c.shop.internal"]);
    // One byte of the signature is another one.
    const bytes = Buffer.from(request.replace(/-----[^-]+-----|\s/g, ""), "base64");
    bytes[bytes.length - 20]! ^= 1;
    const broken = `-----BEGIN CERTIFICATE REQUEST-----\n${bytes.toString("base64")}\n-----END CERTIFICATE REQUEST-----\n`;
    expect((await refused(issue({ names: [], request: broken }))).code).toBe("invalid_request");
  });
  test("a rule that became stricter counts for a renewal as well", async () => {
    const { id } = await boss.call(certificateProfiles.create, { ...at, body: { name: "changing", authority } });
    const { certificate } = await issue({ profile: "changing", names: ["old.test"] });
    await boss.call(certificateProfiles.update, { ...at, profile: id, body: { permitted: ["new.test"] } });
    const again = () => boss.call(certificates.renew, { ...at, certificate: certificate!.id, body: {} });
    expect((await refused(again())).message).toContain("old.test");
    await server.services.system
      .update(rows)
      .set({ nextTryAt: new Date(0) })
      .where(eq(rows.id, certificate!.id));
    await dueCertificates(server.services);
    const now = await boss.call(certificates.get, { ...at, certificate: certificate!.id });
    expect(now).toMatchObject({ version: 1 });
    expect(now.problem).toContain("old.test");
    await boss.call(certificateProfiles.delete, { ...at, profile: id });
    expect((await refused(again())).code).toBe("conflict");
  });
  test("there is one place that signs, whatever door somebody comes through", () => {
    const folder = `${import.meta.dir}/../../apps/api/src/modules/certificates`;
    const files = readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts"));
    const signing = files.filter((file) => /\bsigner\.sign\(/.test(readFileSync(`${folder}/${file}`, "utf8")));
    expect(signing).toEqual(["issue.ts"]);
  });

  describe("who may", () => {
    test("is said for each profile", async () => {
      const dev = await join(server, boss, "Dev");
      await boss.call(projects.grant, {
        ...at,
        body: {
          principal: { kind: "user", id: dev.person.id },
          rules: [
            { effect: "allow", actions: ["project.read"] },
            { effect: "allow", actions: ["certificates.issue", "certificates.read"], names: ["narrow"] },
          ],
        },
      });
      const { certificate } = await issue({ names: ["dev.shop.internal"] }, dev);
      expect(certificate).toMatchObject({ owner: { kind: "user", name: "Dev" } });
      expect((await refused(issue({ profile: "default", names: ["dev.test"] }, dev))).code).toBe("not_allowed");
      // The private key is a right of its own.
      const files = (who: Client) => who.call(certificates.files, { ...at, certificate: certificate!.id, body: {} });
      expect((await refused(files(dev))).code).toBe("not_allowed");
      expect((await files(boss)).key).toContain("BEGIN PRIVATE KEY");
      const other = (await issue({ profile: "default", names: ["hidden.test"] })).certificate!;
      expect((await refused(dev.call(certificates.get, { ...at, certificate: other.id }))).code).toBe("not_found");
      const { items } = await dev.call(certificates.list, { ...at, query: { limit: 200 } });
      expect(items.length).toBeGreaterThan(1);
      expect(items.every(({ profile }) => profile?.name === "narrow")).toBe(true);
      expect((await refused(dev.call(authorities.create, { ...at, body: { name: "own", kind: "root" } }))).code).toBe(
        "not_allowed",
      );
    });
  });

  describe("approvals", () => {
    let dev: Awaited<ReturnType<typeof join>>;
    let lead: Awaited<ReturnType<typeof join>>;
    beforeAll(async () => {
      dev = await join(server, boss, "Asker");
      lead = await join(server, boss, "Lead");
      for (const [who, role] of [
        [dev, "developer"],
        [lead, "viewer"],
      ] as const)
        await boss.call(projects.grant, {
          ...at,
          body: { principal: { kind: "user", id: who.person.id }, role },
        });
      await boss.call(certificateProfiles.create, {
        ...at,
        body: {
          name: "asked",
          authority,
          permitted: ["asked.test"],
          steps: [{ approvers: [{ kind: "user", id: lead.person.id }], needed: 1 }],
        },
      });
    });
    const ask = async (body: Partial<Wish>) => (await issue({ profile: "asked", ...body }, dev)).request!;
    const decide = (request: string, decision: "approve" | "refuse", who: Client = lead) =>
      who.call(requests.review, { ...at, request, body: { decision, comment: "" } });
    const mine = async (name: string) => (await boss.call(certificates.list, { ...at, query: { search: name } })).items;

    test("a certificate waits until somebody says yes, and then is made", async () => {
      const id = await ask({ names: ["a.asked.test"], reason: "For the new shop" });
      expect(await mine("a.asked.test")).toEqual([]);
      const shown = await lead.call(requests.get, { ...at, request: id });
      expect(shown).toMatchObject({
        kind: "certificate",
        environment: "",
        mayReview: true,
        certificate: { profile: "asked", names: ["a.asked.test"], days: 90 },
      });
      expect((await refused(decide(id, "approve", dev))).code).toBe("not_allowed");
      expect(await decide(id, "approve")).toMatchObject({ status: "merged" });
      const [made] = await mine("a.asked.test");
      expect(made).toMatchObject({ state: "good", owner: { name: "Asker" } });
      // Nobody has to be asked again only because time went by.
      const again = await dev.call(certificates.renew, { ...at, certificate: made!.id, body: {} });
      expect(again).toMatchObject({ request: null, certificate: { version: 2 } });
    });
    test("what the profile refuses is not even asked", async () => {
      expect((await refused(ask({ names: ["a.other.test"] }))).message).toContain("a.other.test");
    });
    test("a no means no", async () => {
      expect(await decide(await ask({ names: ["b.asked.test"] }), "refuse")).toMatchObject({ status: "refused" });
      expect(await mine("b.asked.test")).toEqual([]);
    });
    test("a yes does not help against a rule that changed meanwhile", async () => {
      const id = await ask({ names: ["c.asked.test"] });
      await boss.call(certificateProfiles.update, { ...at, profile: "asked", body: { excluded: ["c.asked.test"] } });
      expect(await decide(id, "approve")).toMatchObject({ status: "outdated" });
      expect(await mine("c.asked.test")).toEqual([]);
    });
    test("nor somebody who lost the right meanwhile", async () => {
      const id = await ask({ names: ["d.asked.test"] });
      const held = (await boss.call(projects.access, at)).items;
      await boss.call(projects.revoke, { ...at, grant: held.find((one) => one.principal.name === "Asker")!.id });
      expect(await decide(id, "approve")).toMatchObject({ status: "refused" });
      expect(await mine("d.asked.test")).toEqual([]);
    });
  });

  test("the inventory finds a certificate by any of its names and by its number, those that end first at the top", async () => {
    await issue({ names: ["first.shop.internal", "second.shop.internal"], days: 3 });
    const list = (query: object) => boss.call(certificates.list, { ...at, query });
    const [found] = (await list({ search: "SECOND.shop" })).items;
    expect(found!.name).toBe("first.shop.internal");
    const { versions } = await boss.call(certificates.get, { ...at, certificate: found!.id });
    const serial = versions[0]!.serial!.match(/../g)!.join(":").toUpperCase();
    expect((await list({ search: serial })).items.map(({ id }) => id)).toEqual([found!.id]);
    const all: { id: string; endsAt: string | null }[] = [];
    let after: string | undefined;
    do {
      const page = await list({ limit: 2, ...(after && { after }) });
      all.push(...page.items);
      after = page.next ?? undefined;
    } while (after);
    expect(new Set(all.map(({ id }) => id)).size).toBe(all.length);
    expect(all.length).toBeGreaterThan(5);
    expect(all.map(({ endsAt }) => endsAt)).toEqual(all.map(({ endsAt }) => endsAt).toSorted());
    expect(all[0]!.id).toBe(found!.id);
    expect((await list({ profile: "asked" })).items).toHaveLength(1);
  });
  test("a certificate from elsewhere is kept too, and nobody forgets it", async () => {
    const { Authority } = await import("@hirz/certificates");
    const root = await Authority.make("Elsewhere", "ecdsa-p256", 100);
    const pair = await newPair("ecdsa-p256");
    const wish = { name: "far.test", names: ["far.test"], for: "server" as const, key: pair.publicKey };
    const [one, two] = [
      root.sign({ ...wish, days: 5, from: new Date(Date.now() - 80 * 86_400_000 + 75 * 86_400_000) }),
      root.sign({ ...wish, days: 80 }),
    ];
    const bring = (body: object) => boss.call(certificates.import, { ...at, body: body as never });
    const kept = await bring({ certificate: one + root.certificate, key: pair.key });
    expect(kept).toMatchObject({ via: "imported", authority: null, hasKey: true, names: ["far.test"] });
    expect((await refused(bring({ certificate: one }))).code).toBe("already_exists");
    expect(
      (await refused(boss.call(certificates.revoke, { ...at, certificate: kept.id, body: {} }))).message,
    ).toContain("signed it");
    expect(await bring({ certificate: two, replaces: kept.id })).toMatchObject({
      id: kept.id,
      version: 2,
      hasKey: false,
    });
    expect((await refused(bring({ certificate: saved("x", "") }))).code).toBe("invalid_request");
    await boss.call(certificates.delete, { ...at, certificate: kept.id });
  });
});
