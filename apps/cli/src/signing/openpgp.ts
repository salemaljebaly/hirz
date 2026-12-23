import { createHash, createPublicKey } from "node:crypto";
import type { KeyHash, KeyKind } from "@hirz/contracts";

/**
 * Just enough of OpenPGP (RFC 9580, keys and signatures of version 4, which
 * every GnuPG reads) to sign with a key whose private half is elsewhere.
 */
type Signed = { kind: KeyKind; publicKey: Buffer; createdAt: Date };
/** Signs a hash. The form of the answer is the raw one: r and s of a curve one after the other. */
export type SignHash = (hash: KeyHash, digest: Buffer) => Promise<Buffer>;

const algorithms = { rsa: 1, ecdsa: 19, ed25519: 22 };
const hashNumbers: Record<KeyHash, number> = { sha256: 8, sha384: 9, sha512: 10 };
const curves: Partial<Record<KeyKind, { id: string; hash: KeyHash }>> = {
  "ecdsa-p256": { id: "2a8648ce3d030107", hash: "sha256" },
  "ecdsa-p384": { id: "2b81040022", hash: "sha384" },
  "ecdsa-p521": { id: "2b81040023", hash: "sha512" },
  ed25519: { id: "2b06010401da470f01", hash: "sha512" },
};
/** The one that a curve needs. RSA takes the one that was asked for. */
export const hashFor = (kind: KeyKind, wish?: KeyHash) => curves[kind]?.hash ?? wish ?? "sha256";

const uint = (value: number, bytes: number) => {
  const made = Buffer.alloc(bytes);
  made.writeUIntBE(value, 0, bytes);
  return made;
};
/** A whole number of any size: how many bits it has, then the bits without zeros before them. */
function mpi(bytes: Buffer) {
  const start = bytes.findIndex((byte) => byte !== 0);
  if (start < 0) return uint(0, 2);
  const number = bytes.subarray(start);
  return Buffer.concat([uint((number.length - 1) * 8 + (32 - Math.clz32(number[0]!)), 2), number]);
}
const packet = (tag: number, body: Buffer) =>
  Buffer.concat([
    Buffer.from([0xc0 | tag]),
    body.length < 192
      ? uint(body.length, 1)
      : body.length < 8384
        ? uint(body.length - 192 + (192 << 8), 2)
        : Buffer.concat([Buffer.from([255]), uint(body.length, 4)]),
    body,
  ]);

const seconds = (date: Date) => Math.floor(date.getTime() / 1000);
function publicBody({ kind, publicKey, createdAt }: Signed) {
  const jwk = createPublicKey({ key: publicKey, format: "der", type: "spki" }).export({ format: "jwk" });
  const part = (text: string | undefined) => Buffer.from(text ?? "", "base64url");
  const curve = curves[kind];
  const id = curve && Buffer.from(curve.id, "hex");
  const [algorithm, material] = !id
    ? [algorithms.rsa, [mpi(part(jwk.n)), mpi(part(jwk.e))]]
    : [
        kind === "ed25519" ? algorithms.ed25519 : algorithms.ecdsa,
        [
          uint(id.length, 1),
          id,
          mpi(Buffer.concat([Buffer.from([kind === "ed25519" ? 0x40 : 4]), part(jwk.x), part(jwk.y)])),
        ],
      ];
  return {
    algorithm,
    body: Buffer.concat([Buffer.from([4]), uint(seconds(createdAt), 4), Buffer.from([algorithm]), ...material]),
  };
}
const framed = (body: Buffer) => Buffer.concat([Buffer.from([0x99]), uint(body.length, 2), body]);
export const fingerprintOf = (key: Signed) =>
  createHash("sha1")
    .update(framed(publicBody(key).body))
    .digest("hex")
    .toUpperCase();

const subpacket = (type: number, ...value: Buffer[]) => {
  const body = Buffer.concat([Buffer.from([type]), ...value]);
  return Buffer.concat([uint(body.length, 1), body]);
};
export const types = { binary: 0x00, text: 0x01, name: 0x13 } as const;

/** A signature over `content`, which is given in parts so that a file of any size fits. */
export async function signature(
  key: Signed,
  type: number,
  content: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  sign: SignHash,
  { at = new Date(), hash, more = [] }: { at?: Date; hash?: KeyHash | undefined; more?: Buffer[] } = {},
) {
  const { algorithm } = publicBody(key);
  const chosen = hashFor(key.kind, hash);
  const fingerprint = Buffer.from(fingerprintOf(key), "hex");
  const hashed = Buffer.concat([
    subpacket(33, Buffer.from([4]), fingerprint),
    subpacket(2, uint(seconds(at), 4)),
    ...more,
  ]);
  const head = Buffer.concat([Buffer.from([4, type, algorithm, hashNumbers[chosen]]), uint(hashed.length, 2), hashed]);
  const making = createHash(chosen);
  for await (const part of content) making.update(part);
  const digest = making
    .update(head)
    .update(Buffer.from([4, 0xff]))
    .update(uint(head.length, 4))
    .digest();
  const made = await sign(chosen, digest);
  const half = made.length / 2;
  const numbers = algorithm === algorithms.rsa ? [mpi(made)] : [mpi(made.subarray(0, half)), mpi(made.subarray(half))];
  const issuer = subpacket(16, fingerprint.subarray(-8));
  return packet(2, Buffer.concat([head, uint(issuer.length, 2), issuer, digest.subarray(0, 2), ...numbers]));
}

/** What others import to check signatures: the public key, whose it is, and the key's own word for that. */
export async function certificateOf(key: Signed, name: string, sign: SignHash) {
  const { body } = publicBody(key);
  const who = Buffer.from(name);
  const own = await signature(
    key,
    types.name,
    [framed(body), Buffer.concat([Buffer.from([0xb4]), uint(who.length, 4), who])],
    sign,
    {
      at: key.createdAt,
      more: [
        // It certifies and signs, and it likes these ciphers and hashes, the best first.
        subpacket(27, Buffer.from([0x03])),
        subpacket(11, Buffer.from([9, 8, 7])),
        subpacket(21, Buffer.from([10, 9, 8])),
        subpacket(30, Buffer.from([0x01])),
      ],
    },
  );
  return Buffer.concat([packet(6, body), packet(13, who), own]);
}

function crc24(bytes: Uint8Array) {
  let crc = 0xb704ce;
  for (const byte of bytes) {
    crc ^= byte << 16;
    for (let i = 0; i < 8; i++) {
      crc <<= 1;
      if (crc & 0x1000000) crc ^= 0x1864cfb;
    }
  }
  return crc & 0xffffff;
}
export function armored(kind: "SIGNATURE" | "PUBLIC KEY BLOCK", bytes: Buffer) {
  const lines = bytes.toString("base64").replace(/.{1,64}/g, "$&\n");
  const sum = uint(crc24(bytes), 3).toString("base64");
  return `-----BEGIN PGP ${kind}-----\n\n${lines}=${sum}\n-----END PGP ${kind}-----\n`;
}
/** A text that stays readable, with its signature below it. */
export async function clearSigned(key: Signed, text: string, sign: SignHash, hash?: KeyHash) {
  const lines = text.replace(/\r?\n$/, "").split(/\r?\n/);
  // Spaces at the end of a line do not count, because they get lost on the way.
  const counted = Buffer.from(lines.map((line) => line.replace(/[ \t]+$/, "")).join("\r\n"));
  const made = await signature(key, types.text, [counted], sign, { hash });
  const shown = lines.map((line) => (line.startsWith("-") ? `- ${line}` : line)).join("\n");
  const name = hashFor(key.kind, hash).toUpperCase();
  return `-----BEGIN PGP SIGNED MESSAGE-----\nHash: ${name}\n\n${shown}\n${armored("SIGNATURE", made)}`;
}
