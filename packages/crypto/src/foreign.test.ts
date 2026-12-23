import { expect, test } from "bun:test";
import { openMatchFile } from "./foreign";

/** Made with the code of fastlane 2.243.0 itself. */
const made = {
  today: "bWF0Y2hfZW5jcnlwdGVkX3YyX1/0bQAebNgTBOKTAieNppoAEIxU5XhBKMhQ\nJ8N/KjXz6CIXLn0TeA==\n",
  "before, with an old OpenSSL": "U2FsdGVkX1/B05wKtCmbUa4U51bKET58qWxbZ8FG3lw=\n",
  "before, with a newer one": "U2FsdGVkX18xMjM0NTY3OPedXg130jrqWCse/JaS75M=\n",
};
const fits = (plain: Buffer) => plain.toString().includes("private key");

test("files of fastlane match open with their password, whatever wrote them", () => {
  for (const [when, file] of Object.entries(made)) {
    expect([when, openMatchFile("correct horse", Buffer.from(file), fits).toString()]).toEqual([
      when,
      "a private key\n",
    ]);
    expect(() => openMatchFile("wrong horse", Buffer.from(file), fits)).toThrow();
  }
});
test("a changed file, one that opens to nonsense, and something else do not open", () => {
  const bytes = Buffer.from(made.today, "base64");
  bytes[bytes.length - 1]! ^= 1;
  expect(() => openMatchFile("correct horse", Buffer.from(bytes.toString("base64")), () => true)).toThrow();
  expect(() => openMatchFile("correct horse", Buffer.from(made.today), () => false)).toThrow();
  for (const other of ["", "hello", "Salted__"])
    expect(() => openMatchFile("correct horse", Buffer.from(other), () => true)).toThrow();
});
