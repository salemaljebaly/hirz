import {
  constants,
  createCipheriv,
  createDecipheriv,
  type KeyObject,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
} from "node:crypto";

/**
 * What SCEP (RFC 8894) wraps its messages in: AES-CBC, with a key for that is
 * locked to an RSA key (PKCS #1 v1.5). The protocol knows nothing newer. The
 * signature around it is what protects the content from changes, so whoever
 * opens an envelope has to have checked that signature first.
 */
export type EnvelopeCipher = "aes-128-cbc" | "aes-256-cbc";
const sizeOf = (cipher: EnvelopeCipher) => (cipher === "aes-128-cbc" ? 16 : 32);

export function lockFor(recipient: KeyObject, bytes: Uint8Array, cipher: EnvelopeCipher = "aes-256-cbc") {
  const [key, iv] = [randomBytes(sizeOf(cipher)), randomBytes(16)];
  const locked = createCipheriv(cipher, key, iv);
  return {
    iv,
    key: publicEncrypt({ key: recipient, padding: constants.RSA_PKCS1_PADDING }, key),
    content: Buffer.concat([locked.update(bytes), locked.final()]),
  };
}
type Locked = { cipher: EnvelopeCipher; iv: Uint8Array; key: Uint8Array; content: Uint8Array };

/**
 * Takes the key out of its padding: 0, 2, random bytes that are not zero, 0,
 * and the key. Where each of them stands is known from the start, so every
 * byte is looked at, whatever the first one says. When one of them is wrong
 * the answer is a key made up on the spot. Otherwise somebody could learn to
 * open what others sent by asking again and again (Bleichenbacher).
 */
function keyIn(padded: Buffer, size: number): Buffer {
  const madeUp = randomBytes(size);
  const end = padded.length - size - 1;
  let wrong = padded[0]! | (padded[1]! ^ 2) | padded[end]!;
  // Below zero only for a zero, and then the whole of `wrong` becomes something else than zero.
  for (let i = 2; i < end; i++) wrong |= (padded[i]! - 1) >> 8;
  // All ones when something was wrong, and nothing when it was not.
  const mask = ((wrong | -wrong) >> 31) & 0xff;
  return Buffer.from(madeUp.map((byte, i) => (byte & mask) | (padded[end + 1 + i]! & ~mask)));
}
/** Nothing when it cannot be opened, and never why. */
export function unlock(own: string, { cipher, iv, key, content }: Locked): Buffer | undefined {
  try {
    // The runtime takes this padding off for nobody any more, because most do it wrong.
    const padded = privateDecrypt({ key: own, padding: constants.RSA_NO_PADDING }, key);
    const open = createDecipheriv(cipher, keyIn(padded, sizeOf(cipher)), iv);
    return Buffer.concat([open.update(content), open.final()]);
  } catch {
    return;
  }
}
