import { expect, test } from "bun:test";
import { allows } from "./licences";

test("a licence that is not on the list is refused", () => {
  for (const good of ["MIT", "(MIT OR GPL-3.0)", "Apache-2.0 AND MIT", "MIT License"])
    expect({ good, allows: allows(good) }).toEqual({ good, allows: true });
  for (const bad of [
    "GPL-3.0",
    "AGPL-3.0-only",
    "BUSL-1.1",
    "SSPL-1.0",
    "MIT AND GPL-2.0",
    "none",
    "SEE LICENSE IN LICENSE",
    "UNLICENSED",
  ])
    expect({ bad, allows: allows(bad) }).toEqual({ bad, allows: false });
});
test("brackets count, and a slash means or", () => {
  expect(["ISC AND (Apache-2.0 OR GPL-2.0)", "MIT/Apache-2.0", "(MIT AND ISC)"].map(allows)).toEqual([
    true,
    true,
    true,
  ]);
  expect(["(MIT OR Apache-2.0) AND GPL-3.0", "LGPL-3.0/GPL-3.0"].map(allows)).toEqual([false, false]);
});
