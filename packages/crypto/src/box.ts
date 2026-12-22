import { createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, type KeyObject } from "node:crypto";
import { hsalsa, xsalsa20poly1305 } from "@noble/ciphers/salsa.js";
import { u32 } from "@noble/ciphers/utils.js";
import { blake2b } from "@noble/hashes/blake2.js";

const head = { public: "302a300506032b656e032100", private: "302e020100300506032b656e04220420" };
const publicKeyOf = (raw: Uint8Array) =>
  createPublicKey({ key: Buffer.concat([Buffer.from(head.public, "hex"), raw]), format: "der", type: "spki" });
const rawOf = (key: KeyObject) => (key.export({ format: "der", type: "spki" }) as Buffer).subarray(-32);
const sharedKey = (privateKey: KeyObject, publicKey: KeyObject) => {
  const key = new Uint32Array(8);
  const sigma = new TextEncoder().encode("expand 32-byte k");
  const shared = new Uint8Array(diffieHellman({ privateKey, publicKey }));
  hsalsa(u32(sigma), u32(shared), new Uint32Array(4), key);
  return new Uint8Array(key.buffer);
};
const nonceOf = (from: Uint8Array, to: Uint8Array) => blake2b(Buffer.concat([from, to]), { dkLen: 24 });

/** libsodium's `crypto_box_seal`: only who holds the private key can read it. Some services want values this way. */
export function sealedBox(publicKey: Uint8Array, text: string): Buffer {
  const own = generateKeyPairSync("x25519");
  const from = rawOf(own.publicKey);
  const key = sharedKey(own.privateKey, publicKeyOf(publicKey));
  return Buffer.concat([from, xsalsa20poly1305(key, nonceOf(from, publicKey)).encrypt(Buffer.from(text))]);
}
export function openSealedBox(privateKey: Uint8Array, sealed: Uint8Array): Buffer {
  const der = Buffer.concat([Buffer.from(head.private, "hex"), privateKey]);
  const own = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  const from = sealed.subarray(0, 32);
  const key = sharedKey(own, publicKeyOf(from));
  return Buffer.from(xsalsa20poly1305(key, nonceOf(from, rawOf(createPublicKey(own)))).decrypt(sealed.subarray(32)));
}
