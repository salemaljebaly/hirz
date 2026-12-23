import { expect, test } from "bun:test";
import { dynamicKinds } from "@hirz/contracts";
import { oneTimeCode } from "./totp";

const parse = (settings: object) => dynamicKinds.totp.settings.parse(settings);
/** The seeds of RFC 6238, appendix B, in base 32. */
const seeds = {
  SHA1: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
  SHA256: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA====",
  SHA512: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNA=",
};
test.each([
  [59, "94287082", "46119246", "90693936"],
  [1_111_111_109, "07081804", "68084774", "25091201"],
  [1_111_111_111, "14050471", "67062674", "99943326"],
  [1_234_567_890, "89005924", "91819424", "93441116"],
  [2_000_000_000, "69279037", "90698825", "38618901"],
  [20_000_000_000, "65353130", "77737706", "47863826"],
])("the codes of RFC 6238 at second %p", (second, sha1, sha256, sha512) => {
  const codes = [sha1, sha256, sha512];
  for (const [i, algorithm] of (["SHA1", "SHA256", "SHA512"] as const).entries()) {
    const { code, until } = oneTimeCode(parse({ seed: seeds[algorithm], digits: "8", algorithm }), second * 1000);
    expect(code).toBe(codes[i]!);
    expect(until.getTime()).toBe((Math.floor(second / 30) + 1) * 30_000);
  }
});
test("what a QR code holds says how the code is made", () => {
  const seed = `otpauth://totp/Shop:ada?secret=${seeds.SHA256.replace(/=+$/, "")}&algorithm=SHA256&digits=8&period=60`;
  const same = parse({
    seed: "gezd gnbv gy3t qojq gezd gnbv gy3t qojq gezd gnbv gy3t qojq geza",
    digits: "8",
    period: 60,
    algorithm: "SHA256",
  });
  expect(oneTimeCode(parse({ seed }), 59_000)).toEqual(oneTimeCode(same, 59_000));
  expect(() => oneTimeCode(parse({ seed: "not a setup key!" }))).toThrow("This is not a setup key.");
});
