import { expect, test } from "bun:test";
import { createCipheriv, hkdfSync } from "node:crypto";
import * as fc from "fast-check";
import { CannotOpen, encodeContext, fingerprint, localRootKey, newKey, open, parseRootKey, seal } from "./index";

const place = { org: "o1", project: "p1", environment: "e1", secret: "s1", version: 1 };
const hex = (text: string) => Buffer.from(text, "hex");

test("AES-256-GCM matches the vector of the GCM specification (test case 16)", () => {
  const cipher = createCipheriv(
    "aes-256-gcm",
    hex("feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308"),
    hex("cafebabefacedbaddecaf888"),
  );
  cipher.setAAD(hex("feedfacedeadbeeffeedfacedeadbeefabaddad2"));
  const plain = hex(
    "d9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a721c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39",
  );
  const text = Buffer.concat([cipher.update(plain), cipher.final()]);
  expect(text.toString("hex")).toBe(
    "522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f662",
  );
  expect(cipher.getAuthTag().toString("hex")).toBe("76fc6ece0f4e1768cddf8853bb2d551b");
});

test("HKDF-SHA-256 matches RFC 5869, test case 1", () => {
  const out = hkdfSync(
    "sha256",
    hex("0b".repeat(22)),
    hex("000102030405060708090a0b0c"),
    hex("f0f1f2f3f4f5f6f7f8f9"),
    42,
  );
  expect(Buffer.from(out).toString("hex")).toBe(
    "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865",
  );
});

test("any value opens again in its own place", () => {
  const key = newKey();
  fc.assert(
    fc.property(fc.uint8Array({ maxLength: 2000 }), (bytes) => {
      const value = Buffer.from(bytes);
      return open(key, seal(key, 3, value, place), place).equals(value);
    }),
    { numRuns: 1000 },
  );
});

test("a value moved to another secret, version, environment, project or organisation does not open", () => {
  const key = newKey();
  const sealed = seal(key, 1, "value", place);
  for (const field of Object.keys(place)) {
    expect(() => open(key, sealed, { ...place, [field]: "other" })).toThrow(CannotOpen);
  }
  expect(() => open(newKey(), sealed, place)).toThrow(CannotOpen);
});

test("any single flipped bit is noticed", () => {
  const key = newKey();
  const sealed = seal(key, 1, "a value that matters", place);
  fc.assert(
    fc.property(fc.nat(sealed.length * 8 - 1), (bit) => {
      const changed = Buffer.from(sealed);
      const at = bit >> 3;
      changed[at] = (changed[at] ?? 0) ^ (1 << (bit & 7));
      try {
        open(key, changed, place);
        return false;
      } catch (error) {
        return error instanceof CannotOpen;
      }
    }),
    { numRuns: 10_000 },
  );
});

test("no salt repeats in 1,000,000 encryptions", () => {
  const key = newKey();
  const seen = new Set<string>();
  for (let i = 0; i < 1_000_000; i++) seen.add(seal(key, 1, "x", place).toString("latin1", 5, 37));
  expect(seen.size).toBe(1_000_000);
}, 120_000);

test("two contexts never encode the same way", () => {
  const encode = (context: Record<string, string>) => encodeContext(context).toString("hex");
  expect(encode({ a: "bc" })).not.toBe(encode({ ab: "c" }));
  expect(encode({ a: "1", b: "2" })).toBe(encode({ b: "2", a: "1" }));
});

test("a missing, short or repeated root key is refused", () => {
  for (const bad of [undefined, "", "secret", "00".repeat(32), "ab".repeat(32), "changeme".repeat(8)]) {
    expect(() => parseRootKey(bad)).toThrow();
  }
  const good = newKey();
  expect(parseRootKey(good.toString("hex")).equals(good)).toBe(true);
  expect(parseRootKey(good.toString("base64")).equals(good)).toBe(true);
});

test("a wrapped key opens only for its owner", async () => {
  const root = localRootKey(newKey(), "local");
  const inner = newKey();
  const wrapped = await root.wrap(inner, { org: "a" });
  expect((await root.unwrap(wrapped, { org: "a" })).equals(inner)).toBe(true);
  expect(root.unwrap(wrapped, { org: "b" })).rejects.toThrow(CannotOpen);
});

test("equal values have equal fingerprints only under the same key", () => {
  const key = newKey();
  expect(fingerprint(key, "v").equals(fingerprint(key, "v"))).toBe(true);
  expect(fingerprint(key, "v").equals(fingerprint(newKey(), "v"))).toBe(false);
});
