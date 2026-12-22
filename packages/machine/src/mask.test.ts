import { expect, test } from "bun:test";
import { hidden, masker, missing } from "./mask";

const through = (texts: string[], parts: string[]) => {
  const mask = masker(texts);
  const out = parts.map((part) => mask.write(Buffer.from(part)));
  return Buffer.concat([...out, mask.end()]).toString();
};

test("a text is hidden wherever the output is cut", () => {
  const text = "before s3cr3t-välue after s3cr3t-välue";
  const bytes = Buffer.from(text);
  for (let cut = 0; cut <= bytes.length; cut++) {
    const mask = masker(["s3cr3t-välue"]);
    const out = [mask.write(bytes.subarray(0, cut)), mask.write(bytes.subarray(cut)), mask.end()];
    expect(Buffer.concat(out).toString()).toBe("before *** after ***");
  }
  expect(through(["s3cr3t"], [..."xs3cr3ty s3cr3"])).toBe("x***y s3cr3");
});
test("one inside another and two that overlap leave nothing over", () => {
  for (const parts of [["xabcdefx"], [..."xabcdefx"], ["xabcd", "efx"]]) {
    expect(through(["abcd", "abcdef"], parts)).toBe("x***x");
    expect(through(["xabcd", "cdefx"], parts)).toBe("***");
  }
});
test("it is random in every way and never lets one through", () => {
  const letter = () => "ab"[Math.floor(Math.random() * 2)];
  const word = (length: number) => Array.from({ length }, letter).join("");
  for (let round = 0; round < 3000; round++) {
    const texts = [word(3), word(4), word(5)];
    const parts = Array.from({ length: 6 }, () => word(Math.floor(Math.random() * 6)));
    const out = through(texts, parts);
    expect(texts.filter((text) => out.includes(text))).toEqual([]);
    expect(out).toBe(through(texts, [parts.join("")]));
  }
});
test("every form of a value is hidden, and what stands in every log is told instead", () => {
  const key = "-----BEGIN KEY-----\nabc+def/ghi=\n-----END KEY-----";
  const { texts, shown } = hidden({ KEY: key, PIN: "12", DEBUG: "true", PASSWORD: 'p"w d/1' });
  expect(shown).toEqual(["PIN", "DEBUG"]);
  const line = [key, JSON.stringify({ key }), "abc+def/ghi=", btoa('p"w d/1'), encodeURIComponent('p"w d/1')].join(" ");
  expect(through(texts, [line])).toBe('*** {"key":"***"} *** *** ***');
  expect(missing("A, B\nC", { A: "1", B: "" })).toEqual(["B", "C"]);
});
test("a lot of output is fast", () => {
  const texts = Array.from({ length: 500 }, () => crypto.randomUUID());
  const mask = masker(texts);
  const part = Buffer.from("a line of the log that says nothing at all\n".repeat(1500));
  const from = performance.now();
  for (let i = 0; i < 50; i++) mask.write(part);
  expect(performance.now() - from).toBeLessThan(2500);
});
