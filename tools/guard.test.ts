import { expect, test } from "bun:test";
import { check } from "./guard";

const rules = (file: string, text: string) => check(file, text).map((problem) => problem.rule);
const key = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");

test("refuses the name of another project, but not in a migration guide", () => {
  expect(rules("apps/api/src/a.ts", "// same as Infisical")).toHaveLength(1);
  expect(rules("docs/migrate/from-infisical.md", "Infisical")).toHaveLength(0);
});
test("refuses a test that is switched off", () => {
  expect(rules("packages/a/a.test.ts", 'test.skip("x", () => {})')).toHaveLength(1);
  expect(rules("packages/a/a.test.ts", 'test("x", () => {})')).toHaveLength(0);
});
test("refuses a private key and reports its line", () => {
  expect(check("docs/a.md", `one\n${key}`)).toEqual([{ file: "docs/a.md", line: 2, rule: "holds a private key" }]);
});
test("refuses process.env outside the config package", () => {
  expect(rules("apps/api/src/a.ts", "process.env.X")).toHaveLength(1);
  expect(rules("packages/config/src/a.ts", "process.env.X")).toHaveLength(0);
});
test("refuses @ts-ignore", () => {
  expect(rules("apps/web/a.tsx", "// @ts-ignore")).toHaveLength(1);
});
test("refuses Bun.write to a pipe", () => {
  expect(rules("apps/cli/src/a.ts", "await Bun.write(Bun.stdout, text)")).toHaveLength(1);
  expect(rules("apps/cli/src/a.ts", "await Bun.write(file, text)")).toHaveLength(0);
});
