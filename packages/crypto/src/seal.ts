import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Sealed value, version 1:
 *
 *   1 byte   format version
 *   4 bytes  version of the key that sealed it
 *   32 bytes salt
 *   n bytes  AES-256-GCM ciphertext
 *   16 bytes tag
 *
 * Each value has its own key and nonce, both derived from the salt, so the
 * usual limit on messages under one AES-GCM key does not apply. The header and
 * the context are authenticated: a value moved to another place does not open.
 */
const FORMAT = 1;
const HEADER = 5;
const SALT = 32;
const TAG = 16;
const KEY = 32;
const NONCE = 12;

/** Where a value lives. Every field is authenticated together with the value. */
export type Context = Readonly<Record<string, string | number>>;

export class CannotOpen extends Error {
  override name = "CannotOpen";
  constructor() {
    super("The value cannot be opened: the key, the place or the content is not the one it was sealed with.");
  }
}

/** Length-prefixed, in a fixed order, so two contexts never encode the same way. */
export function encodeContext(context: Context, before = ""): Buffer {
  // One letter for each byte, and one buffer at the end. A folder is opened with hundreds of these.
  let all = before;
  for (const name of Object.keys(context).sort())
    for (const text of [name, String(context[name])]) {
      const plain = Buffer.byteLength(text) === text.length;
      const bytes = plain ? text : Buffer.from(text, "utf8").toString("latin1");
      const { length } = bytes;
      all += String.fromCharCode(length >>> 24, (length >>> 16) & 255, (length >>> 8) & 255, length & 255) + bytes;
    }
  return Buffer.from(all, "latin1");
}

function derive(key: Buffer, salt: Buffer) {
  const bytes = Buffer.from(hkdfSync("sha256", key, salt, "hirz/seal/v1", KEY + NONCE));
  return { key: bytes.subarray(0, KEY), nonce: bytes.subarray(KEY) };
}

function assertKey(key: Buffer) {
  if (key.length !== KEY) throw new Error("A key has to be 32 bytes.");
}

export function seal(key: Buffer, keyVersion: number, value: Buffer | string, context: Context): Buffer {
  assertKey(key);
  const header = Buffer.alloc(HEADER);
  header.writeUInt8(FORMAT, 0);
  header.writeUInt32BE(keyVersion, 1);
  const salt = randomBytes(SALT);
  const own = derive(key, salt);
  const cipher = createCipheriv("aes-256-gcm", own.key, own.nonce);
  cipher.setAAD(Buffer.concat([header, encodeContext(context)]));
  const text = Buffer.concat([
    cipher.update(typeof value === "string" ? Buffer.from(value, "utf8") : value),
    cipher.final(),
  ]);
  return Buffer.concat([header, salt, text, cipher.getAuthTag()]);
}

/** The key version is readable without the key, so the caller can load the right one. */
export function keyVersionOf(sealed: Buffer): number {
  if (sealed.length < HEADER + SALT + TAG || sealed.readUInt8(0) !== FORMAT) throw new CannotOpen();
  return sealed.readUInt32BE(1);
}

export function open(key: Buffer, sealed: Buffer, context: Context): Buffer {
  assertKey(key);
  keyVersionOf(sealed);
  const own = derive(key, sealed.subarray(HEADER, HEADER + SALT));
  try {
    const decipher = createDecipheriv("aes-256-gcm", own.key, own.nonce, { authTagLength: TAG });
    decipher.setAAD(encodeContext(context, sealed.toString("latin1", 0, HEADER)));
    decipher.setAuthTag(sealed.subarray(-TAG));
    const text = decipher.update(sealed.subarray(HEADER + SALT, -TAG));
    // Nothing is left to come. This is where the tag is checked, and it throws.
    decipher.final();
    return text;
  } catch {
    throw new CannotOpen();
  }
}

export const newKey = () => randomBytes(KEY);

export function sameBytes(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}
