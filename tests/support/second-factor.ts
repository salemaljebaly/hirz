import { createHmac } from "node:crypto";
import type { Client } from "./server";

/** RFC 6238, as an authenticator application does it. */
export function code(secret: string, at = Date.now()) {
  const bits = [...secret.replace(/=+$/, "")]
    .map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0"))
    .join("");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => Number.parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const hash = createHmac("sha1", key).update(counter).digest();
  const offset = hash.at(-1)! & 15;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
export async function enable(client: Client, password = "a long enough password") {
  const response = await client.fetch("/api/auth/two-factor/enable", {
    method: "POST",
    body: { password },
  });
  const { totpURI, backupCodes } = await response.json();
  const secret = new URL(totpURI).searchParams.get("secret")!;
  return {
    secret,
    backupCodes: backupCodes as string[],
    confirm: (value: string) =>
      client.fetch("/api/auth/two-factor/verify-totp", { method: "POST", body: { code: value } }),
  };
}

/** A second factor from beginning to end. */
export async function secure(client: Client) {
  const mine = await enable(client);
  if (!(await mine.confirm(code(mine.secret))).ok) throw new Error("The second factor was not taken.");
}
