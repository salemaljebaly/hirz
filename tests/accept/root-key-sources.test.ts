import { expect, test } from "bun:test";
import { readSettings } from "@hirz/config";
import { rootKeyOf } from "../../apps/api/src/services";

const base = { DATABASE_URL: "postgres://x@localhost/x", HIRZ_SESSION_SECRET: "x".repeat(32) };
test("the server refuses to start with a missing, short or known-default root key", () => {
  for (const key of [
    "",
    "short",
    "0".repeat(64),
    "00112233445566778899aabbccddeeff".slice(0, 32),
    "changeme".repeat(4),
  ]) {
    expect(() => rootKeyOf(readSettings({ ...base, HIRZ_ROOT_KEY: key }))).toThrow();
  }
});
