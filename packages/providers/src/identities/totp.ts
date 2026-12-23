import { createHmac } from "node:crypto";
import type { DynamicSettings } from "@hirz/contracts";
import { issuing } from "../credentials";
import { ProviderError } from "../http";

const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function bytesOf(seed: string) {
  const clean = seed.toUpperCase().replace(/[\s=-]/g, "");
  let [bits, held] = [0, 0];
  const out: number[] = [];
  for (const letter of clean) {
    const value = letters.indexOf(letter);
    if (value < 0) throw new ProviderError("One-time codes", 400, "bad_seed", "This is not a setup key.");
    held = (held << 5) | value;
    bits += 5;
    if (bits < 8) continue;
    bits -= 8;
    out.push((held >> bits) & 255);
    held &= (1 << bits) - 1;
  }
  return Buffer.from(out);
}
/** RFC 6238. */
export function oneTimeCode(settings: DynamicSettings<"totp">, now = Date.now()) {
  let { seed, digits, period, algorithm } = settings;
  if (seed.startsWith("otpauth://")) {
    const from = new URL(seed).searchParams;
    seed = from.get("secret") ?? "";
    digits = (from.get("digits") as typeof digits) ?? digits;
    period = Number(from.get("period") ?? period);
    algorithm = (from.get("algorithm")?.toUpperCase() as typeof algorithm) ?? algorithm;
  }
  const count = Math.floor(now / 1000 / period);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(count));
  const hash = createHmac(algorithm, bytesOf(seed)).update(message).digest();
  const at = hash.at(-1)! & 15;
  const value = (hash.readUInt32BE(at) & 0x7f_ff_ff_ff) % 10 ** Number(digits);
  return { code: String(value).padStart(Number(digits), "0"), until: new Date((count + 1) * period * 1000) };
}
export const totpDynamic = issuing<undefined, "totp">("totp", {
  issuer: (_, settings) => ({
    async issue() {
      const { code, until } = oneTimeCode(settings);
      return { fields: { code }, until };
    },
    remove: async () => false,
  }),
});
