import { createDecipheriv, createHash, createHmac, pbkdf2Sync } from "node:crypto";
import { CannotOpen, sameBytes } from "./seal";

/**
 * Opens files that other programs locked with a password: PKCS #12 (RFC 7292)
 * the older keystore of Java and what fastlane match keeps. Some of these locks are weak today, and the
 * files exist all the same. Nothing of ours is locked this way: this only reads.
 */
type HashName = "sha1" | "sha224" | "sha256" | "sha384" | "sha512";
/** More than any program uses. A file must not keep the server busy for minutes. */
const mostRounds = { quick: 1_000_000, slow: 200_000 };
const within = (rounds: number, most: number) => {
  if (!(rounds >= 1 && rounds <= most)) throw new CannotOpen();
  return rounds;
};

const blockOf = (hash: HashName) => (hash === "sha384" || hash === "sha512" ? 128 : 64);
const purposes = { key: 1, iv: 2, checksum: 3 };
/** What PKCS #12 makes from a password (RFC 7292, appendix B.2). */
function derived(
  hash: HashName,
  password: string,
  salt: Buffer,
  rounds: number,
  purpose: keyof typeof purposes,
  length: number,
): Buffer {
  within(rounds, mostRounds.slow);
  const size = blockOf(hash);
  const filled = (bytes: Buffer) =>
    bytes.length ? Buffer.alloc(Math.ceil(bytes.length / size) * size, bytes) : Buffer.alloc(0);
  const input = Buffer.concat([filled(salt), filled(Buffer.from(`${password}\0`, "utf16le").swap16())]);
  const made: Buffer[] = [];
  for (let have = 0; have < length; ) {
    let part = createHash(hash).update(Buffer.alloc(size, purposes[purpose])).update(input).digest();
    for (let round = 1; round < rounds; round++) part = createHash(hash).update(part).digest();
    made.push(part);
    have += part.length;
    // Every block of the input goes up by the part and by one, before the next part is made.
    const add = Buffer.alloc(size, part);
    for (let block = 0; block < input.length; block += size) {
      let carry = 1;
      for (let at = size - 1; at >= 0; at--) {
        carry += input[block + at]! + add[at]!;
        input[block + at] = carry & 255;
        carry >>= 8;
      }
    }
  }
  return Buffer.concat(made).subarray(0, length);
}

/** Named after the algorithm, with the bytes of its key and, for two of them, how much of it is really secret. */
const oldCiphers = {
  "3des": { cipher: "des-ede3-cbc", key: 24 },
  "3des-2": { cipher: "des-ede3-cbc", key: 16 },
  "rc2-128": { cipher: "rc2-cbc", key: 16 },
  "rc2-40": { cipher: "rc2-40-cbc", key: 5 },
} as const;
export type PasswordLock =
  | {
      kind: "pbes2";
      hash: HashName;
      salt: Buffer;
      rounds: number;
      cipher: "aes-128-cbc" | "aes-192-cbc" | "aes-256-cbc" | "des-ede3-cbc";
      iv: Buffer;
    }
  | { kind: "pkcs12"; cipher: keyof typeof oldCiphers; salt: Buffer; rounds: number };
const keySizes = { "aes-128-cbc": 16, "aes-192-cbc": 24, "aes-256-cbc": 32, "des-ede3-cbc": 24 };

export function openWithPassword(password: string, lock: PasswordLock, locked: Buffer): Buffer {
  const { salt, rounds } = lock;
  try {
    let decipher: ReturnType<typeof createDecipheriv>;
    if (lock.kind === "pbes2") {
      const key = pbkdf2Sync(password, salt, within(rounds, mostRounds.quick), keySizes[lock.cipher], lock.hash);
      decipher = createDecipheriv(lock.cipher, key, lock.iv);
    } else {
      const { cipher, key: length } = oldCiphers[lock.cipher];
      let key = derived("sha1", password, salt, rounds, "key", length);
      // Two keys mean that the first one is used again at the end.
      if (lock.cipher === "3des-2") key = Buffer.concat([key, key.subarray(0, 8)]);
      decipher = createDecipheriv(cipher, key, derived("sha1", password, salt, rounds, "iv", 8));
    }
    return Buffer.concat([decipher.update(locked), decipher.final()]);
  } catch {
    throw new CannotOpen();
  }
}
/** Whether the checksum of a PKCS #12 file is right, which it is only with the right password. */
export const checksumFits = (
  password: string,
  { hash, salt, rounds, sum }: { hash: HashName; salt: Buffer; rounds: number; sum: Buffer },
  bytes: Uint8Array,
) => {
  const key = derived(hash, password, salt, rounds, "checksum", sum.length);
  return sameBytes(createHmac(hash, key).update(bytes).digest(), sum);
};

const javaPassword = (password: string) => Buffer.from(password, "utf16le").swap16();
/** The checksum at the end of an old Java keystore. The words in it are part of the format. */
export const javaChecksumFits = (password: string, store: Buffer) =>
  sameBytes(
    createHash("sha1")
      .update(javaPassword(password))
      .update("Mighty Aphrodite")
      .update(store.subarray(0, -20))
      .digest(),
    store.subarray(-20),
  );
/** A private key in an old Java keystore: a salt, the key under a chain of hashes, and a checksum. */
export function openJavaKey(password: string, locked: Buffer): Buffer {
  if (locked.length <= 40) throw new CannotOpen();
  const secret = javaPassword(password);
  const [salt, inner, sum] = [locked.subarray(0, 20), locked.subarray(20, -20), locked.subarray(-20)];
  const plain = Buffer.alloc(inner.length);
  let mask = salt;
  for (let at = 0; at < inner.length; at++) {
    if (at % 20 === 0) mask = createHash("sha1").update(secret).update(mask).digest();
    plain[at] = inner[at]! ^ mask[at % 20]!;
  }
  if (!sameBytes(createHash("sha1").update(secret).update(plain).digest(), sum)) throw new CannotOpen();
  return plain;
}

const [matchOld, matchNew] = ["Salted__", "match_encrypted_v2__"].map((text) => Buffer.from(text)) as [Buffer, Buffer];
/**
 * A file that fastlane match has locked, in one of its two ways. The older one
 * has no checksum, so a wrong password can open it to nonsense: `fits` says
 * whether it is what it should be.
 */
export function openMatchFile(password: string, file: Buffer, fits: (plain: Buffer) => boolean): Buffer {
  const locked = Buffer.from(file.toString("latin1"), "base64");
  const ways: (() => Buffer)[] = [];
  if (locked.subarray(0, matchNew.length).equals(matchNew)) {
    const rest = locked.subarray(matchNew.length);
    const [salt, tag, content] = [rest.subarray(0, 8), rest.subarray(8, 24), rest.subarray(24)];
    ways.push(() => {
      const made = pbkdf2Sync(password, salt, 10_000, 32 + 12 + 24, "sha256");
      const options = { authTagLength: 16 };
      const decipher = createDecipheriv("aes-256-gcm", made.subarray(0, 32), made.subarray(32, 44), options);
      decipher.setAAD(made.subarray(44)).setAuthTag(tag);
      return Buffer.concat([decipher.update(content), decipher.final()]);
    });
  } else if (locked.subarray(0, matchOld.length).equals(matchOld)) {
    const [salt, content] = [locked.subarray(8, 16), locked.subarray(16)];
    // Which of the two it was depends on the OpenSSL of the computer that wrote it.
    for (const hash of ["md5", "sha256"])
      ways.push(() => {
        let made = Buffer.alloc(0);
        for (let last = made; made.length < 48; made = Buffer.concat([made, last]))
          last = createHash(hash).update(last).update(password).update(salt).digest();
        const decipher = createDecipheriv("aes-256-cbc", made.subarray(0, 32), made.subarray(32, 48));
        return Buffer.concat([decipher.update(content), decipher.final()]);
      });
  }
  for (const open of ways) {
    try {
      const plain = open();
      if (fits(plain)) return plain;
    } catch {}
  }
  throw new CannotOpen();
}
export type { HashName };
