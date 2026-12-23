import { createCipheriv, createHash, createHmac, pbkdf2, randomBytes } from "node:crypto";
import { promisify } from "node:util";

const derive = promisify(pbkdf2);
/** As many rounds as programs of today still open without a noticeable wait. */
const rounds = 200_000;
/**
 * What files that go to other programs are locked with (PBES2 of RFC 8018).
 * Only for a file that leaves. What we keep ourselves has keys and no passwords.
 */
export async function lockWithPassword(password: string, bytes: Uint8Array) {
  const [salt, iv] = [randomBytes(16), randomBytes(16)];
  const cipher = createCipheriv("aes-256-cbc", await derive(password, salt, rounds, 32, "sha256"), iv);
  return { salt, iv, rounds, locked: Buffer.concat([cipher.update(bytes), cipher.final()]) };
}

/** The key that PKCS #12 makes from a password for its checksum (RFC 7292, appendix B), with SHA-256. */
function checksumKey(password: string, salt: Buffer) {
  const text = Buffer.from(`${password}\0`, "utf16le").swap16();
  const filled = (bytes: Buffer) => Buffer.alloc(Math.ceil(bytes.length / 64) * 64, bytes);
  let key = Buffer.concat([Buffer.alloc(64, 3), filled(salt), filled(text)]);
  for (let round = 0; round < rounds; round++) key = createHash("sha256").update(key).digest();
  return key;
}
export function checksumWithPassword(password: string, bytes: Uint8Array) {
  const salt = randomBytes(16);
  return { salt, rounds, sum: createHmac("sha256", checksumKey(password, salt)).update(bytes).digest() };
}
