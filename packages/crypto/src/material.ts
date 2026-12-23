import {
  constants,
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  privateDecrypt,
  privateEncrypt,
  publicDecrypt,
  publicEncrypt,
  randomBytes,
  sign,
  verify,
} from "node:crypto";
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { p256, p384, p521 } from "@noble/curves/nist.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { CannotOpen, sameBytes } from "./seal";

/**
 * Keys that others use through us. Every one is a published standard, taken as
 * it is, so what they make can be opened and checked with any other tool.
 *
 * Material is the raw key of a symmetric algorithm and PKCS #8 of all others. A
 * public key is SubjectPublicKeyInfo. Both are DER.
 */
export type Hash = "sha256" | "sha384" | "sha512";
/** What is signed: the message, or a hash of it that somebody made already. */
export type Signed = { message: Buffer } | { digest: Buffer };
type Made = { make(): Buffer /** Refuses what is not a key of this kind. */; read(material: Buffer): Buffer };
type Pair = Made & { publicKey(material: Buffer): Buffer };

export type Cipher = Made & {
  use: "encrypt";
  publicKey?: Pair["publicKey"];
  /** The longest text, when there is one. */
  most?: number;
  encrypt(material: Buffer, text: Buffer, context: Buffer): Buffer;
  decrypt(material: Buffer, sealed: Buffer, context: Buffer): Buffer;
};
export type Signer = Pair & {
  use: "sign";
  hashes: Hash[];
  /** The two forms that signatures of a curve have: DER, and two numbers side by side. */
  raw?: { from(der: Buffer): Buffer; to(raw: Buffer): Buffer };
  /** Whether a hash is enough. For the others the message itself is part of what is computed. */
  takesDigest: boolean;
  sign(material: Buffer, what: Signed, hash: Hash): Buffer;
  verify(publicKey: Buffer, what: Signed, hash: Hash, signature: Buffer): boolean;
};
export type Authenticator = Made & {
  publicKey?: never;
  use: "mac";
  mac(material: Buffer, message: Buffer): Buffer;
};
export type Encapsulator = Pair & {
  use: "agree";
  encapsulate(publicKey: Buffer): Promise<{ secret: Buffer; ciphertext: Buffer }>;
  decapsulate(material: Buffer, ciphertext: Buffer): Promise<Buffer>;
};
export type Algorithm = Cipher | Signer | Authenticator | Encapsulator;

export class NotThisKey extends Error {
  override name = "NotThisKey";
}
export const sizes: Record<Hash, number> = { sha256: 32, sha384: 48, sha512: 64 };
const NONCE = 12;
const TAG = 16;

const bytes = (length: number): Made => ({
  make: () => randomBytes(length),
  read(material) {
    if (material.length !== length) throw new NotThisKey(`This key has to be ${length} bytes long.`);
    return material;
  },
});
/** The nonce stands first and the tag last, the way most libraries write it. */
const gcm = (bits: 128 | 256): Cipher => {
  const name = `aes-${bits}-gcm` as const;
  return {
    ...bytes(bits / 8),
    use: "encrypt",
    encrypt(key, text, context) {
      const nonce = randomBytes(NONCE);
      const cipher = createCipheriv(name, key, nonce);
      cipher.setAAD(context);
      return Buffer.concat([nonce, cipher.update(text), cipher.final(), cipher.getAuthTag()]);
    },
    decrypt(key, sealed, context) {
      if (sealed.length < NONCE + TAG) throw new CannotOpen();
      try {
        const decipher = createDecipheriv(name, key, sealed.subarray(0, NONCE), { authTagLength: TAG });
        decipher.setAAD(context);
        decipher.setAuthTag(sealed.subarray(-TAG));
        return Buffer.concat([decipher.update(sealed.subarray(NONCE, -TAG)), decipher.final()]);
      } catch {
        throw new CannotOpen();
      }
    },
  };
};
const chacha: Cipher = {
  ...bytes(32),
  use: "encrypt",
  encrypt(key, text, context) {
    const nonce = randomBytes(NONCE);
    return Buffer.concat([nonce, chacha20poly1305(key, nonce, context).encrypt(text)]);
  },
  decrypt(key, sealed, context) {
    if (sealed.length < NONCE + TAG) throw new CannotOpen();
    try {
      return Buffer.from(chacha20poly1305(key, sealed.subarray(0, NONCE), context).decrypt(sealed.subarray(NONCE)));
    } catch {
      throw new CannotOpen();
    }
  },
};
const hmac = (hash: Hash): Authenticator => ({
  ...bytes(sizes[hash]),
  use: "mac",
  // A key from somewhere else may have another length. One that is shorter than half of the hash is weak.
  read(material) {
    if (material.length < sizes[hash] / 2 || material.length > 1024)
      throw new NotThisKey(`This key has to have between ${sizes[hash] / 2} and 1024 bytes.`);
    return material;
  },
  mac: (key, message) => createHmac(hash, key).update(message).digest(),
});

const privateOf = (key: Buffer) => createPrivateKey({ key, format: "der", type: "pkcs8" });
const publicOf = (key: Buffer) => createPublicKey({ key, format: "der", type: "spki" });
const spki = (key: KeyObject) => key.export({ format: "der", type: "spki" }) as Buffer;
const pkcs8 = (key: KeyObject) => key.export({ format: "der", type: "pkcs8" }) as Buffer;
/** A pair that the runtime knows how to make, read and write. */
function pair(what: string, make: () => KeyObject, fits: (key: KeyObject) => boolean): Pair {
  return {
    make: () => pkcs8(make()),
    read(material) {
      let key: KeyObject;
      try {
        key = privateOf(material);
      } catch {
        throw new NotThisKey(`This is not ${what} in the form PKCS #8.`);
      }
      if (!fits(key)) throw new NotThisKey(`This is a private key, but not ${what}.`);
      return pkcs8(key);
    },
    publicKey: (material) => spki(createPublicKey(privateOf(material) as never)),
  };
}
const rsa = (bits: number) =>
  pair(
    `an RSA key of ${bits} bits`,
    () => generateKeyPairSync("rsa", { modulusLength: bits }).privateKey,
    ({ asymmetricKeyType: type, asymmetricKeyDetails: about }) =>
      type === "rsa" && about?.modulusLength === bits && about.publicExponent === 65537n,
  );
const oaep = (bits: number): Cipher => {
  const padding = { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" };
  return {
    ...rsa(bits),
    use: "encrypt",
    most: bits / 8 - 2 * 32 - 2,
    encrypt: (material, text, oaepLabel) =>
      publicEncrypt({ key: createPublicKey(privateOf(material) as never), ...padding, oaepLabel }, text),
    decrypt(material, sealed, oaepLabel) {
      try {
        return privateDecrypt({ key: privateOf(material), ...padding, oaepLabel }, sealed);
      } catch {
        throw new CannotOpen();
      }
    },
  };
};

const checked = (work: () => boolean) => {
  try {
    return work();
  } catch {
    // A signature that cannot even be read is a wrong one.
    return false;
  }
};
const pss = (bits: number): Signer => {
  const how = (key: KeyObject, hash: Hash) => ({
    ...{ key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: sizes[hash] },
  });
  const message = (what: Signed) => {
    if ("digest" in what) throw new NotThisKey("This key signs a message and not its hash.");
    return what.message;
  };
  return {
    ...rsa(bits),
    ...{ use: "sign", hashes: ["sha256", "sha384", "sha512"], takesDigest: false },
    sign: (material, what, hash) => sign(hash, message(what), how(privateOf(material), hash)),
    verify: (publicKey, what, hash, signature) =>
      checked(() => verify(hash, message(what), how(publicOf(publicKey), hash), signature)),
  };
};
/** RFC 8017, 9.2: how a hash is written before RSA signs it. */
const written: Record<Hash, string> = {
  sha256: "3031300d060960864801650304020105000420",
  sha384: "3041300d060960864801650304020205000430",
  sha512: "3051300d060960864801650304020305000440",
};
const pkcs1 = (bits: number): Signer => {
  const { RSA_PKCS1_PADDING: padding } = constants;
  const digested = (digest: Buffer, hash: Hash) => Buffer.concat([Buffer.from(written[hash], "hex"), digest]);
  return {
    ...rsa(bits),
    ...{ use: "sign", hashes: ["sha256", "sha384", "sha512"], takesDigest: true },
    sign: (material, what, hash) =>
      "digest" in what
        ? privateEncrypt({ key: privateOf(material), padding }, digested(what.digest, hash))
        : sign(hash, what.message, { key: privateOf(material), padding }),
    verify: (publicKey, what, hash, signature) =>
      checked(() =>
        "digest" in what
          ? signature.length === bits / 8 &&
            sameBytes(publicDecrypt({ key: publicOf(publicKey), padding }, signature), digested(what.digest, hash))
          : verify(hash, what.message, { key: publicOf(publicKey), padding }, signature),
      ),
  };
};

type Curve = typeof p256;
/** The point at the end of a public key, and the number inside a private one, for the curves library. */
const point = (publicKey: Buffer, length: number) => publicKey.subarray(-length);
const der = { prehash: false, format: "der", lowS: false } as const;
const forms = ({ Signature }: { Signature: Curve["Signature"] }): Signer["raw"] => ({
  from: (signature) => Buffer.from(Signature.fromBytes(signature, "der").toBytes("compact")),
  to: (signature) => Buffer.from(Signature.fromBytes(signature, "compact").toBytes("der")),
});
/** The runtime signs messages. It has no way to sign a hash, so for that there is the library. */
const nist = (name: string, hash: Hash, curve: Curve, field: number): Signer => {
  const scalar = (material: Buffer) => {
    const { d } = privateOf(material).export({ format: "jwk" });
    return Buffer.from(d!, "base64url");
  };
  return {
    ...pair(
      `a key on the curve ${name}`,
      () => generateKeyPairSync("ec", { namedCurve: name }).privateKey,
      (key) => key.asymmetricKeyType === "ec" && key.export({ format: "jwk" }).crv === name,
    ),
    ...{ use: "sign", hashes: [hash], takesDigest: true, raw: forms(curve) },
    sign: (material, what) =>
      "digest" in what
        ? Buffer.from(curve.sign(what.digest, scalar(material), der))
        : sign(hash, what.message, privateOf(material)),
    verify: (publicKey, what, _, signature) =>
      checked(() =>
        "digest" in what
          ? curve.verify(signature, what.digest, point(publicKey, 2 * field + 1), der)
          : verify(hash, what.message, publicOf(publicKey), signature),
      ),
  };
};
/** The curve that ledgers use. The runtime does not know it, so its two forms are written here. */
const koblitz: Signer = (() => {
  const head = {
    private: Buffer.from("308184020100301006072a8648ce3d020106052b8104000a046d306b0201010420", "hex"),
    middle: Buffer.from("a144034200", "hex"),
    public: Buffer.from("3056301006072a8648ce3d020106052b8104000a034200", "hex"),
  };
  const wrap = (scalar: Buffer) =>
    Buffer.concat([head.private, scalar, head.middle, secp256k1.getPublicKey(scalar, false)]);
  const scalarOf = (material: Buffer) => material.subarray(head.private.length, head.private.length + 32);
  const hashed = (what: Signed) =>
    "digest" in what ? what.digest : createHash("sha256").update(what.message).digest();
  return {
    ...{ use: "sign", hashes: ["sha256"], takesDigest: true, raw: forms(secp256k1) },
    make: () => wrap(Buffer.from(secp256k1.utils.randomSecretKey())),
    read(material) {
      const scalar = scalarOf(material);
      const good =
        material.length === head.private.length + 32 + head.middle.length + 65 &&
        secp256k1.utils.isValidSecretKey(scalar);
      if (!good || !sameBytes(wrap(scalar), material))
        throw new NotThisKey("This is not a key on the curve secp256k1 in the form PKCS #8 with its public key.");
      return material;
    },
    publicKey: (material) => Buffer.concat([head.public, secp256k1.getPublicKey(scalarOf(material), false)]),
    sign: (material, what) => Buffer.from(secp256k1.sign(hashed(what), scalarOf(material), der)),
    verify: (publicKey, what, _, signature) =>
      checked(() => secp256k1.verify(signature, hashed(what), point(publicKey, 65), der)),
  };
})();
/** Algorithms that hash the message themselves. */
const whole = (made: Pair): Signer => {
  const message = (what: Signed) => {
    if ("digest" in what) throw new NotThisKey("This key signs a message and not its hash.");
    return what.message;
  };
  return {
    ...made,
    ...{ use: "sign", hashes: [], takesDigest: false },
    sign: (material, what) => sign(null, message(what), privateOf(material)),
    verify: (publicKey, what, _, signature) =>
      checked(() => verify(null, message(what), publicOf(publicKey), signature)),
  };
};

/**
 * The algorithms that a quantum computer does not break, FIPS 203 and 204.
 * Their key is a short seed, and everything else is computed from it. OpenSSL
 * writes the seed together with the long form, so that is read as well.
 */
const seeded = (name: string, title: string, oid: number, length: 32 | 64, tail: (publicKey: Buffer) => Buffer) => {
  const head = Buffer.from([
    ...[0x30, length + 20, 2, 1, 0, 0x30, 11, 6, 9, 0x60, 0x86, 0x48, 1, 0x65, 3, 4, oid >> 8, oid & 255],
    ...[4, length + 2, 0x80, length],
  ]);
  const type = head.subarray(5, 18);
  const both = Buffer.from([4, length]);
  const it = pair(
    title,
    () => privateOf(Buffer.concat([head, randomBytes(length)])),
    (key) => key.asymmetricKeyType === name,
  );
  return {
    ...it,
    read(material) {
      // 4 bytes of head, 3 of version, the algorithm, then two heads of 4 bytes before the pair of seed and long form.
      const at = 7 + type.length + 8;
      const long = material.subarray(7, 7 + type.length).equals(type) && material.subarray(at, at + 2).equals(both);
      if (!long) return it.read(material);
      const seed = Buffer.concat([head, material.subarray(at + 2, at + 2 + length)]);
      if (!material.includes(tail(it.publicKey(seed)))) throw new NotThisKey("The two halves of this key do not fit.");
      return it.read(seed);
    },
  } satisfies Pair;
};
const raw = (publicKey: Buffer) => publicKey.subarray(22);
/** The long form has the hash of the public key inside. */
const lattice = (size: 44 | 65 | 87, oid: number) =>
  whole(
    seeded(`ml-dsa-${size}`, `an ML-DSA-${size} key with its seed`, oid, 32, (key) =>
      createHash("shake256", { outputLength: 64 }).update(raw(key)).digest(),
    ),
  );
const kem = (size: 768 | 1024, oid: number): Encapsulator => {
  const name = `ML-KEM-${size}`;
  type Subtle = {
    importKey(form: string, key: Buffer, name: string, leaves: boolean, uses: string[]): Promise<CryptoKey>;
    encapsulateBits(name: string, key: CryptoKey): Promise<{ sharedKey: ArrayBuffer; ciphertext: ArrayBuffer }>;
    decapsulateBits(name: string, key: CryptoKey, ciphertext: Buffer): Promise<ArrayBuffer>;
  };
  // The types of the runtime do not know these yet.
  const subtle = crypto.subtle as unknown as Subtle;
  return {
    ...seeded(name.toLowerCase(), `an ${name} key with its seed`, oid, 64, raw),
    use: "agree",
    async encapsulate(publicKey) {
      const key = await subtle.importKey("spki", publicKey, name, false, ["encapsulateBits"]);
      const { sharedKey, ciphertext } = await subtle.encapsulateBits(name, key);
      return { secret: Buffer.from(sharedKey), ciphertext: Buffer.from(ciphertext) };
    },
    async decapsulate(material, ciphertext) {
      const key = await subtle.importKey("pkcs8", material, name, false, ["decapsulateBits"]);
      try {
        return Buffer.from(await subtle.decapsulateBits(name, key, ciphertext));
      } catch {
        throw new CannotOpen();
      }
    },
  };
};

export const algorithms = {
  "aes-256-gcm": gcm(256),
  "aes-128-gcm": gcm(128),
  "chacha20-poly1305": chacha,
  "rsa-oaep-2048": oaep(2048),
  "rsa-oaep-3072": oaep(3072),
  "rsa-oaep-4096": oaep(4096),
  ed25519: whole(
    pair(
      "an Ed25519 key",
      () => generateKeyPairSync("ed25519").privateKey,
      (key) => key.asymmetricKeyType === "ed25519",
    ),
  ),
  "ecdsa-p256": nist("P-256", "sha256", p256, 32),
  "ecdsa-p384": nist("P-384", "sha384", p384, 48),
  "ecdsa-p521": nist("P-521", "sha512", p521, 66),
  "ecdsa-secp256k1": koblitz,
  "rsa-pss-2048": pss(2048),
  "rsa-pss-3072": pss(3072),
  "rsa-pss-4096": pss(4096),
  "rsa-pkcs1-2048": pkcs1(2048),
  "rsa-pkcs1-3072": pkcs1(3072),
  "rsa-pkcs1-4096": pkcs1(4096),
  "ml-dsa-44": lattice(44, 0x0311),
  "ml-dsa-65": lattice(65, 0x0312),
  "ml-dsa-87": lattice(87, 0x0313),
  "hmac-sha256": hmac("sha256"),
  "hmac-sha384": hmac("sha384"),
  "hmac-sha512": hmac("sha512"),
  "ml-kem-768": kem(768, 0x0402),
  "ml-kem-1024": kem(1024, 0x0403),
} as const satisfies Record<string, Algorithm>;
export type AlgorithmName = keyof typeof algorithms;

const armour = (name: string, key: Buffer) =>
  `-----BEGIN ${name} KEY-----\n${key.toString("base64").replace(/.{1,64}/g, "$&\n")}-----END ${name} KEY-----\n`;
export const publicPem = (key: Buffer) => armour("PUBLIC", key);
/** A key as others write it: PEM for one of a pair, base64 for the rest. */
export const materialText = (algorithm: Algorithm, material: Buffer) =>
  algorithm.publicKey ? armour("PRIVATE", material) : material.toString("base64");
/** Reads what `materialText` writes, and the older forms of PEM that OpenSSL still makes. */
export function readMaterial(algorithm: Algorithm, text: string): Buffer {
  const [, label, inside] = /^-----BEGIN ([A-Z0-9 ]+)-----\s([\s\S]+)-----END \1-----\s*$/.exec(text.trim()) ?? [];
  if (!algorithm.publicKey) {
    if (label || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) throw new NotThisKey("Send the raw key as base64.");
    return algorithm.read(Buffer.from(text, "base64"));
  }
  if (!label || !inside) throw new NotThisKey("Send the private key as PEM.");
  if (label.includes("ENCRYPTED") || inside.includes("ENCRYPTED"))
    throw new NotThisKey("This key has a passphrase. Take it off first.");
  if (label === "PRIVATE KEY") return algorithm.read(Buffer.from(inside, "base64"));
  try {
    return algorithm.read(pkcs8(createPrivateKey(text)));
  } catch (error) {
    if (error instanceof NotThisKey) throw error;
    throw new NotThisKey("This PEM block is not a private key that we can read. Convert it to PKCS #8.");
  }
}
/** The public half the way browsers and JWT libraries want it. */
export function publicJwk(name: AlgorithmName, key: Buffer): Record<string, unknown> {
  if (name !== "ecdsa-secp256k1") return { ...publicOf(key).export({ format: "jwk" }) };
  const [x, y] = [key.subarray(-64, -32), key.subarray(-32)].map((part) => part.toString("base64url"));
  return { kty: "EC", crv: "secp256k1", x, y };
}
