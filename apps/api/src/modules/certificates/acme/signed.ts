import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Settings } from "@hirz/config";
import { sha256 } from "@hirz/crypto";
import { type Transaction, usedProofs } from "@hirz/db";
import { calculateJwkThumbprint, compactVerify, flattenedVerify, importJWK, type JWK } from "jose";
import { malformed, Problem } from "./problem";

export const algorithms = ["ES256", "ES384", "ES512", "EdDSA", "Ed25519", "RS256", "PS256"];
const nonceMinutes = 60;
const now = () => Math.floor(Date.now() / 1000);
const mac = (settings: Settings, client: string, head: Buffer) =>
  createHmac("sha256", settings.HIRZ_SESSION_SECRET)
    .update(`acme-nonce/${client}/`)
    .update(head)
    .digest()
    .subarray(0, 16);

/** A nonce says itself until when it is good, so nothing is stored until it was used. */
export function newNonce(settings: Settings, client: string) {
  const head = Buffer.alloc(20);
  randomBytes(16).copy(head);
  head.writeUInt32BE(now() + nonceMinutes * 60, 16);
  return Buffer.concat([head, mac(settings, client, head)]).toString("base64url");
}
export async function takeNonce(tx: Transaction, settings: Settings, orgId: string, client: string, nonce: unknown) {
  const bad = () => new Problem("badNonce", "This nonce is unknown, used or too old. Take the new one and try again.");
  const bytes = Buffer.from(typeof nonce === "string" ? nonce : "", "base64url");
  if (bytes.length !== 36) throw bad();
  const head = bytes.subarray(0, 20);
  const until = head.readUInt32BE(16);
  if (!timingSafeEqual(mac(settings, client, head), bytes.subarray(20)) || until < now()) throw bad();
  const { rowCount } = await tx
    .insert(usedProofs)
    .values({ orgId, hash: sha256(`acme-nonce/${nonce}`), address: client, expiresAt: new Date(until * 1000) })
    .onConflictDoNothing();
  if (!rowCount) throw bad();
}

export type Head = { alg: string; nonce?: string; url?: string; kid?: string; jwk?: JWK };
export type Envelope = { protected: string; payload: string; signature: string };
export function readEnvelope(value: unknown): { envelope: Envelope; head: Head } {
  const it = value as Partial<Envelope> & { header?: unknown };
  const isText = (part: unknown) => typeof part === "string";
  if (!it || !isText(it.protected) || !isText(it.payload) || !isText(it.signature) || it.header !== undefined)
    throw malformed("The body has to be one signed message (JWS) with everything in its protected header.");
  let head: Head;
  try {
    head = JSON.parse(Buffer.from(it.protected!, "base64url").toString());
  } catch {
    throw malformed("The protected header cannot be read.");
  }
  if (!head || typeof head !== "object" || typeof head.alg !== "string") throw malformed("The header names no `alg`.");
  if (!!head.jwk === !!head.kid) throw malformed("The header needs either `jwk` or `kid`.");
  return { envelope: { protected: it.protected!, payload: it.payload!, signature: it.signature! }, head };
}
/** The key of a client, without anything that does not belong into a public key. */
export function publicOnly(key: JWK): JWK {
  const { kty, crv, x, y, n, e, d } = key as Record<string, string>;
  if (d !== undefined) throw new Problem("badPublicKey", "This is a private key. Send the public one.");
  if (kty === "RSA") {
    const bits = Buffer.from(n ?? "", "base64url").length * 8;
    if (bits < 2048 || bits > 8192) throw new Problem("badPublicKey", "An RSA key needs 2048 bits or more.");
    return { kty, n: n!, e: e! };
  }
  if (kty === "EC") return { kty, crv: crv!, x: x!, y: y! };
  if (kty === "OKP") return { kty, crv: crv!, x: x! };
  throw new Problem("badPublicKey", "Only RSA, EC and Ed25519 keys work here.");
}
export async function check({ envelope, head }: ReturnType<typeof readEnvelope>, key: JWK): Promise<Buffer> {
  if (!algorithms.includes(head.alg))
    throw new Problem("badSignatureAlgorithm", `${head.alg} is not accepted.`, 400, { algorithms });
  try {
    const imported = await importJWK(key, head.alg);
    return Buffer.from((await flattenedVerify(envelope, imported, { algorithms })).payload);
  } catch {
    throw malformed("The signature is wrong.");
  }
}
export const thumbprintOf = (key: JWK) =>
  calculateJwkThumbprint(key, "sha256").catch(() => {
    throw new Problem("badPublicKey", "This key cannot be read.");
  });

/** The key of an account outside: it proves that whoever registers was given a secret from here. */
export async function checkBinding(
  binding: unknown,
  expected: { kid: string; secret: string; url: string; key: JWK },
): Promise<void> {
  const no = (message: string) => new Problem("unauthorized", message, 403);
  const it = binding as Partial<Envelope>;
  if (typeof it?.protected !== "string" || typeof it.payload !== "string" || typeof it.signature !== "string")
    throw malformed("The external account binding is no signed message.");
  let head: { alg?: string; kid?: string; url?: string };
  let payload: JWK;
  try {
    const compact = `${it.protected}.${it.payload}.${it.signature}`;
    const checked = await compactVerify(compact, Buffer.from(expected.secret, "base64url"), {
      algorithms: ["HS256", "HS384", "HS512"],
    });
    head = checked.protectedHeader;
    payload = JSON.parse(Buffer.from(checked.payload).toString());
  } catch {
    throw no("The key (HMAC) of the external account is wrong.");
  }
  if (head.kid !== expected.kid) throw no("The key id of the external account is another one.");
  if (head.url !== expected.url) throw no("The external account binding is for another address.");
  if ((await thumbprintOf(publicOnly(payload))) !== (await thumbprintOf(expected.key)))
    throw no("The external account binding is for another key.");
}
