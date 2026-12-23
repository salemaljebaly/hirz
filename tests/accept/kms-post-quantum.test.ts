import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { contract } from "@hirz/contracts";
import { algorithms, CannotOpen, type Encapsulator, NotThisKey, readMaterial } from "@hirz/crypto";
import { ml_dsa44, ml_dsa65, ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768, ml_kem1024 } from "@noble/post-quantum/ml-kem.js";
import { owner, refused, type TestServer, testServer } from "../support/server";
import { acvp, hex, latticeKeys, wycheproof } from "../support/vectors";

/**
 * The vectors of NIST ask for some things that no runtime lets anybody do, such
 * as choosing the randomness or giving a key without its seed. Those are asked
 * of a second implementation, and then both have to agree about every key of
 * the vectors in both directions. Whatever can be asked of ours is.
 */
const lattices = {
  "ML-DSA-44": [algorithms["ml-dsa-44"], ml_dsa44],
  "ML-DSA-65": [algorithms["ml-dsa-65"], ml_dsa65],
  "ML-DSA-87": [algorithms["ml-dsa-87"], ml_dsa87],
} as const;
const kems = {
  "ML-KEM-768": [algorithms["ml-kem-768"], ml_kem768],
  "ML-KEM-1024": [algorithms["ml-kem-1024"], ml_kem1024],
} as const;
type Lattice = keyof typeof lattices;
type Kem = keyof typeof kems;
const isOurs = (name: string): name is Kem => name in kems;

/** The key that belongs to a seed, the way it would be brought along. */
const fromSeed = (algorithm: { make(): Buffer; read(material: Buffer): Buffer }, seed: Buffer) =>
  algorithm.read(Buffer.concat([algorithm.make().subarray(0, -seed.length), seed]));
const raw = (publicKey: Buffer) => publicKey.subarray(22);
/** The same public key as others write it: 22 bytes that say what it is, and the key. */
const spki = (algorithm: { make(): Buffer; publicKey(material: Buffer): Buffer }, key: Buffer) => {
  const head = Buffer.from(algorithm.publicKey(algorithm.make()).subarray(0, 22));
  head.writeUInt16BE(18 + key.length, 2);
  head.writeUInt16BE(1 + key.length, 19);
  return Buffer.concat([head, key]);
};

describe("the vectors of NIST", () => {
  let read: Awaited<ReturnType<typeof acvp>>;
  beforeAll(async () => {
    read = await acvp();
  }, 60_000);

  test("ML-DSA: a seed makes the key that it should, and both sides accept each other's signatures", async () => {
    const all = await read("sign/mldsa/testdata/ML-DSA-keyGen-FIPS204");
    expect(all).toHaveLength(75);
    for (const { group, one, wanted } of all) {
      const [ours, other] = lattices[group.parameterSet as Lattice];
      const key = fromSeed(ours, hex(one.seed!));
      const publicKey = ours.publicKey(key);
      expect(raw(publicKey)).toEqual(hex(wanted.pk!));
      const pair = other.keygen(hex(one.seed!));
      expect(Buffer.from(pair.secretKey)).toEqual(hex(wanted.sk!));
      const message = randomBytes(Number(one.tcId) % 90);
      const signature = ours.sign(key, { message }, "sha256");
      expect(other.verify(signature, message, pair.publicKey)).toBe(true);
      const theirs = Buffer.from(other.sign(message, pair.secretKey));
      expect(ours.verify(publicKey, { message }, "sha256", theirs)).toBe(true);
      theirs[theirs.length >> 1]! ^= 1;
      expect(ours.verify(publicKey, { message }, "sha256", theirs)).toBe(false);
    }
  }, 60_000);
  test("ML-DSA: signatures are made and checked as asked", async () => {
    const made = await read("sign/mldsa/testdata/ML-DSA-sigGen-FIPS204");
    expect(made).toHaveLength(60);
    for (const { group, one, wanted } of made) {
      const [, other] = lattices[group.parameterSet as Lattice];
      const signature = other.internal.sign(hex(one.message!), hex(one.sk!), {
        extraEntropy: one.rnd ? hex(one.rnd) : false,
      });
      expect(Buffer.from(signature)).toEqual(hex(wanted.signature!));
    }
    const checked = await read("sign/mldsa/testdata/ML-DSA-sigVer-FIPS204");
    expect(checked.length).toBeGreaterThan(40);
    for (const { group, one, wanted } of checked) {
      const [, other] = lattices[group.parameterSet as Lattice];
      const right = other.internal.verify(hex(one.signature!), hex(one.message!), hex(one.pk!));
      expect({ id: one.tcId, right }).toEqual({ id: one.tcId, right: wanted.testPassed as unknown as boolean });
    }
  }, 60_000);
  test("ML-KEM: a seed makes the key that it should, and both sides make the same secret", async () => {
    const all = (await read("kem/mlkem/testdata/ML-KEM-keyGen-FIPS203")).filter(({ group }) =>
      isOurs(group.parameterSet!),
    );
    expect(all).toHaveLength(50);
    for (const { group, one, wanted } of all) {
      const [ours, other] = kems[group.parameterSet as Kem] as [Encapsulator, typeof ml_kem768];
      const key = fromSeed(ours, Buffer.concat([hex(one.d!), hex(one.z!)]));
      const publicKey = ours.publicKey(key);
      expect(raw(publicKey)).toEqual(hex(wanted.ek!));
      const mine = await ours.encapsulate(publicKey);
      expect(mine.secret.equals(other.decapsulate(mine.ciphertext, hex(wanted.dk!)))).toBe(true);
      const theirs = other.encapsulate(hex(wanted.ek!));
      expect(await ours.decapsulate(key, Buffer.from(theirs.cipherText))).toEqual(Buffer.from(theirs.sharedSecret));
      // What was changed on the way makes another secret, and nobody is told that it did.
      const changed = Buffer.from(theirs.cipherText);
      changed[7]! ^= 1;
      const other_ = Buffer.from(other.decapsulate(changed, hex(wanted.dk!)));
      expect(await ours.decapsulate(key, changed)).toEqual(other_);
    }
  }, 60_000);
  test("ML-KEM: secrets are made and worked out as asked", async () => {
    const all = (await read("kem/mlkem/testdata/ML-KEM-encapDecap-FIPS203")).filter(({ group }) =>
      isOurs(group.parameterSet!),
    );
    expect(all).toHaveLength(70);
    for (const { group, one, wanted } of all) {
      const [, other] = kems[group.parameterSet as Kem] as [Encapsulator, typeof ml_kem768];
      if (group.function === "encapsulation") {
        const { cipherText, sharedSecret } = other.encapsulate(hex(one.ek!), hex(one.m!));
        expect([Buffer.from(cipherText), Buffer.from(sharedSecret)]).toEqual([hex(wanted.c!), hex(wanted.k!)]);
      } else expect(Buffer.from(other.decapsulate(hex(one.c!), hex(one.dk!)))).toEqual(hex(wanted.k!));
    }
  });
});

test("what went wrong in other libraries goes right here", async () => {
  const read = await wycheproof();
  let count = 0;
  for (const size of [44, 65, 87] as const) {
    const algorithm = algorithms[`ml-dsa-${size}`];
    // A context is a part of the standard that we do not offer.
    for (const group of (await read(`mldsa_${size}_verify`)).testGroups)
      for (const one of group.tests.filter(({ ctx }) => !ctx)) {
        const publicKey = hex(group.publicKeyDer!);
        const right = algorithm.verify(publicKey, { message: hex(one.msg!) }, "sha256", hex(one.sig!));
        expect({ size, id: one.tcId, about: one.comment, right }).toMatchObject({ right: one.result === "valid" });
        count++;
      }
    for (const group of (await read(`mldsa_${size}_sign_seed`)).testGroups.filter((one) => one.privateKeyPkcs8)) {
      const key = algorithm.read(hex(group.privateKeyPkcs8!));
      expect(raw(algorithm.publicKey(key))).toEqual(hex(group.publicKey!));
    }
  }
  for (const size of [768, 1024] as const) {
    const algorithm = algorithms[`ml-kem-${size}`];
    for (const group of (await read(`mlkem_${size}`)).testGroups)
      for (const one of group.tests) {
        const secret = await (async () =>
          algorithm.decapsulate(fromSeed(algorithm, hex(one.seed!)), hex(one.c!)))().catch(() => undefined);
        expect({ size, id: one.tcId, about: one.comment, right: !!secret?.equals(hex(one.K!)) }).toMatchObject({
          right: one.result === "valid",
        });
        count++;
      }
    for (const group of (await read(`mlkem_${size}_encaps`)).testGroups)
      for (const one of group.tests) {
        const taken = await algorithm.encapsulate(spki(algorithm, hex(one.ek!))).then(
          () => true,
          () => false,
        );
        expect({ size, id: one.tcId, about: one.comment, taken }).toMatchObject({ taken: one.result === "valid" });
        count++;
      }
  }
  expect(count).toBeGreaterThan(1000);
}, 60_000);
test("a key comes with its seed, alone or together with the long form", async () => {
  const read = await latticeKeys();
  for (const size of [44, 65, 87] as const) {
    const algorithm = algorithms[`ml-dsa-${size}`];
    const [seed, both] = [await read(`ML-DSA-${size}-seed`), await read(`ML-DSA-${size}-both`)];
    expect(readMaterial(algorithm, both)).toEqual(readMaterial(algorithm, seed));
    // Without the seed there is nothing to compute it from.
    const long = await read(`ML-DSA-${size}-expanded`);
    expect(() => readMaterial(algorithm, long)).toThrow(NotThisKey);
  }
  const both = await read("ML-DSA-65-both");
  const bytes = Buffer.from(both.replace(/-----[^-]+-----/g, ""), "base64");
  bytes[40]! ^= 1;
  expect(() => algorithms["ml-dsa-65"].read(bytes)).toThrow("do not fit");
  expect(() => readMaterial(algorithms["ml-dsa-87"], both)).toThrow(NotThisKey);
  const kem = algorithms["ml-kem-768"];
  await expect(kem.decapsulate(kem.make(), randomBytes(1087))).rejects.toThrow(CannotOpen);
});

describe("over HTTP", () => {
  const { keys, projects } = contract;
  const at = { project: "shop" };
  let server: TestServer;
  let boss: Awaited<ReturnType<typeof owner>>;
  beforeAll(async () => {
    server = await testServer();
    boss = await owner(server, "Boss");
    await boss.call(projects.create, { body: { name: "Shop" } });
  }, 60_000);
  afterAll(() => server.stop());

  test.each(["ml-dsa-44", "ml-dsa-65", "ml-dsa-87"] as const)("%s signs and others can check it", async (kind) => {
    await boss.call(keys.create, { ...at, body: { name: kind, kind } });
    const body = { message: Buffer.from("pay 5 to Mona").toString("base64") };
    const { signature } = await boss.call(keys.sign, { ...at, key: kind, body });
    const verify = (more = {}) => boss.call(keys.verify, { ...at, key: kind, body: { ...body, signature, ...more } });
    expect((await verify()).valid).toBe(true);
    expect((await verify({ message: Buffer.from("pay 9 to Mona").toString("base64") })).valid).toBe(false);
    const { jwk } = await boss.call(keys.publicKey, { ...at, key: kind });
    expect(jwk).toMatchObject({ kty: "AKP", alg: kind.toUpperCase() });
    const [, other] = lattices[kind.toUpperCase() as Lattice];
    const publicKey = Buffer.from(jwk!.pub as string, "base64url");
    expect(other.verify(Buffer.from(signature, "base64"), Buffer.from("pay 5 to Mona"), publicKey)).toBe(true);
  });
  test.each(["ml-kem-768", "ml-kem-1024"] as const)("%s: somebody outside and we get the same secret", async (kind) => {
    await boss.call(keys.create, { ...at, body: { name: kind, kind, exportable: true } });
    const inside = await boss.call(keys.encapsulate, { ...at, key: kind });
    const open = (ciphertext: string) => boss.call(keys.decapsulate, { ...at, key: kind, body: { ciphertext } });
    expect((await open(inside.ciphertext)).secret).toBe(inside.secret);
    const { jwk } = await boss.call(keys.publicKey, { ...at, key: kind });
    const [, other] = kems[kind.toUpperCase() as Kem] as [Encapsulator, typeof ml_kem768];
    const theirs = other.encapsulate(Buffer.from(jwk!.pub as string, "base64url"));
    const sent = `hirz:1:${Buffer.from(theirs.cipherText).toString("base64")}`;
    await boss.call(keys.rotate, { ...at, key: kind, body: {} });
    expect((await open(sent)).secret).toBe(Buffer.from(theirs.sharedSecret).toString("base64"));
    expect((await boss.call(keys.encapsulate, { ...at, key: kind })).version).toBe(2);
    expect((await refused(open("hirz:1:AAAA"))).code).toBe("invalid_request");
    // It leaves and comes back as the same key.
    const { material } = await boss.call(keys.export, { ...at, key: kind, body: { version: 1 } });
    await boss.call(keys.create, { ...at, body: { name: `${kind}-again`, kind, material } });
    const again = await boss.call(keys.decapsulate, { ...at, key: `${kind}-again`, body: { ciphertext: sent } });
    expect(again.secret).toBe(Buffer.from(theirs.sharedSecret).toString("base64"));
    const encrypt = boss.call(keys.encrypt, { ...at, key: kind, body: { text: "eA==" } });
    expect((await refused(encrypt)).code).toBe("invalid_request");
  });
});
