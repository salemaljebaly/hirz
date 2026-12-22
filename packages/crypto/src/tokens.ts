import { createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";

/** A random token with a readable prefix, so scanners and people recognise a leak. */
export function newToken(prefix: string): string {
  return `${prefix}_${randomBytes(32).toString("base64url")}`;
}

/** A token holds 256 random bits, so one fast hash is enough to store it. */
export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

export const sha256 = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex");

/**
 * Keyed fingerprint, used to find equal values. Without the project's key it
 * says nothing about the value, and it differs between projects.
 */
export function fingerprint(key: Buffer, value: string): Buffer {
  const own = Buffer.from(hkdfSync("sha256", key, Buffer.alloc(0), "hirz/fingerprint/v1", 32));
  return createHmac("sha256", own).update(value, "utf8").digest();
}
