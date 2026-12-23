import { describe, expect, test } from "bun:test";
import { scan, scanPatch } from "./index";
import { isRandom, isStandIn, wordiness } from "./values";

const token = "Zf3D0LXCM3EIMbgJpUNnkRtOfOueHznB";
const names = (text: string, path = "") => scan(text, path).map(({ rule, value }) => `${rule} ${value}`);

test("a value that somebody made at random is told from one that somebody wrote", () => {
  for (const random of [
    token,
    "0r3u13gxz20zrvn",
    "3c673adb5917498b5343823917d72c17",
    "enamlm0y73h3vai3ui79u9gon7r87pkn",
  ])
    expect({ random, is: isRandom(random) }).toEqual({ random, is: true });
  for (const word of [
    "shop-production-europe",
    "getHTTPServerName",
    "client_secret_basic",
    "AuthorizationHeaderName",
    "short",
  ])
    expect({ word, is: isRandom(word) }).toEqual({ word, is: false });
  expect(wordiness("authorizationHeader")).toBeGreaterThan(wordiness("xqzvkjwpfhgtqnrb"));
});
test("what stands where a secret goes is not one", () => {
  for (const text of [
    "xxxxxxxxxxxxxxxx",
    "<your token>",
    "${TOKEN}",
    "$TOKEN",
    "{{ .Values.key }}",
    "changeme",
    "abcdefghijklmnop123456",
    "****************",
    "process.env.TOKEN",
    "op://vault/item",
  ])
    expect({ text, is: isStandIn(text) }).toEqual({ text, is: true });
  expect(isStandIn(token)).toBe(false);
});
describe("names", () => {
  test.each([
    `DB_TOKEN=${token}`,
    `"apiKey": "${token}"`,
    `const apiKey: string = '${token}';`,
    `api_key := \`${token}\``,
    `<token>${token}</token>`,
    `<add key="ApiToken" value="${token}" />`,
    `- name: API_TOKEN\n  value: ${token}`,
    `client.setProperty("api.token", "${token}")`,
    `run --token ${token}`,
    `curl -H "Authorization: Bearer ${token}"`,
    `;Password=${token};`,
  ])("%s", (text) => {
    expect(scan(text).map(({ value }) => value)).toEqual([token]);
  });
  test.each([
    `token_id=${token}`,
    `publicKey = "${token}"`,
    `keys = ["token", "${token}"]`,
    `token == "${token}"`,
    `the token ${token}`,
    `integrity "sha512-${token}"`,
  ])("not %s", (text) => {
    expect(scan(text)).toEqual([]);
  });
  test("a plain password counts in a file of settings, and not in a test", () => {
    expect(names("password=summerholiday", "app.properties")).toEqual(["password summerholiday"]);
    expect(names('password: "Winter-Boot-77"', "src/app.ts")).toEqual(["password Winter-Boot-77"]);
    expect(names('password: "Winter-Boot-77"', "src/app.test.ts")).toEqual([]);
    expect(names("password=postgres", ".env")).toEqual([]);
  });
});
test("a line and a column are what an editor shows", () => {
  expect(scan(`a\r\nb\n  token: ${token}\n`)).toMatchObject([{ line: 3, column: 10 }]);
});
test("a patch that arrives in pieces says the same as a whole one", async () => {
  const patch = `\u0001${"a".repeat(40)}\t2026-01-02T03:04:05Z\tSam\n\ndiff --git a/عربي.env b/عربي.env\n--- /dev/null\n+++ b/عربي.env\n@@ -0,0 +1,2 @@\n+A=1\n+API_TOKEN=${token}\n`;
  const bytes = new TextEncoder().encode(patch.repeat(3));
  for (const size of [1, 7, 64, 100_000]) {
    const stream = new ReadableStream<Uint8Array>({
      start(to) {
        for (let at = 0; at < bytes.length; at += size) to.enqueue(bytes.slice(at, at + size));
        to.close();
      },
    });
    const found = await Array.fromAsync(scanPatch(stream));
    expect(found.length).toBe(3);
    expect(found[2]).toMatchObject({ path: "عربي.env", line: 2, author: "Sam", commit: "a".repeat(40) });
  }
});
