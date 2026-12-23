import { expect, test } from "bun:test";
import * as fc from "fast-check";
import { editEnv, formatOf, formats, parse, print } from "./index";

const name = fc.stringMatching(/^[A-Za-z_][A-Za-z0-9_.-]{0,20}$/);
const value = fc.oneof(
  fc.string({ unit: "binary" }).filter((s) => !/[\uD800-\uDFFF]/.test(s) || s.isWellFormed()),
  fc.constantFrom(
    "",
    " padded ",
    "a\nb\r\nc\r",
    "'both' \"quotes\"",
    "$HOME `x` \\n \\",
    "مرحبا 👋🏽",
    "# not a comment",
    "007",
    "no",
    "null",
    "~",
    "-----X-----\nMII\n",
    "\uFEFF",
    "\t",
    "{}",
    "a # b",
  ),
);

test("what is written is read back the same, in every format", () => {
  for (const format of formats) {
    fc.assert(
      fc.property(fc.uniqueArray(fc.record({ name, value }), { selector: (i) => i.name, maxLength: 6 }), (items) => {
        const sorted = (list: { name: string; value: string }[]) =>
          Object.fromEntries(list.map((i) => [i.name, i.value]));
        expect(sorted(parse(print(items, format), format))).toEqual(sorted(items));
      }),
      { numRuns: 3000 },
    );
  }
});

test("an .env file from a shell gives the same values here", async () => {
  const items = ["plain", "with space", "a'b", "$HOME", "`id`", "back\\slash", "line\nbreak"]
    .map((v, i) => ({ name: `V${i}`, value: v }))
    .filter((i) => !i.value.includes("\n"));
  const shell = Bun.spawnSync([
    "sh",
    "-c",
    `${print(items, "env")}printf '%s\\0' ${items.map((i) => `"$${i.name}"`).join(" ")}`,
  ]);
  expect(shell.stdout.toString().split("\0").slice(0, -1)).toEqual(items.map((i) => i.value));
});

test("files people already have are understood", () => {
  expect(
    parse(
      `# The database\nexport DB_URL="postgres://a:b@c/d?x=1" # inline\nEMPTY=\nURL=https://x.dev/#top\nSPACED = hello world  # note\n\nKEY='-----X\nY'\nOLD: yes\r\nTAB="a\\tb"`,
      "env",
    ),
  ).toEqual([
    { name: "DB_URL", value: "postgres://a:b@c/d?x=1", comment: "The database" },
    { name: "EMPTY", value: "" },
    { name: "URL", value: "https://x.dev/#top" },
    { name: "SPACED", value: "hello world" },
    { name: "KEY", value: "-----X\nY" },
    { name: "OLD", value: "yes" },
    { name: "TAB", value: "a\tb" },
  ]);
  expect(parse("PORT: 8080\nFLAG: no\nZIP: 007", "yaml").map((i) => i.value)).toEqual(["8080", "no", "007"]);
  expect(parse('{"A": 1, "B": {"c": true}, "C": null}', "json").map((i) => i.value)).toEqual(["1", '{"c":true}', ""]);
  expect(parse('key,value,note\nA,"x,""y""",hi\n', "csv")).toEqual([{ name: "A", value: 'x,"y"', comment: "hi" }]);
  expect([".env.local", "prod.env", ".dev.vars", "a.yml", "x.JSON", "photo.png"].map(formatOf)).toEqual([
    "env",
    "env",
    "env",
    "yaml",
    "json",
    undefined,
  ]);
});

test("a broken file says where", () => {
  expect(() => parse("A=1\nB='open\n", "env")).toThrow("Line 2: a quote is not closed.");
  expect(() => parse("just words", "env")).toThrow("Line 1");
  expect(() => parse("[1]", "json")).toThrow("object");
  expect(() => parse("a,b\n1,2", "csv")).toThrow("columns");
});

test("changing an .env file leaves everything else in it as it was", () => {
  const file = `# The shop
APP_NAME="My Shop"   # shown to people

export DB_PASSWORD='old'
MULTI="one
two"
DB_PASSWORD=again
LAST=1`;
  const next = editEnv(
    file,
    new Map([
      ["DB_PASSWORD", `it's "$new"\nline`],
      ["MULTI", undefined],
      ["ADDED", "a b"],
      ["NEVER", undefined],
    ]),
  );
  expect(next).toBe(`# The shop
APP_NAME="My Shop"   # shown to people

DB_PASSWORD="it's \\"\\$new\\"\\nline"
LAST=1
ADDED='a b'
`);
  expect(parse(next, "env").map(({ name, value }) => [name, value])).toEqual([
    ["APP_NAME", "My Shop"],
    ["DB_PASSWORD", `it's "$new"\nline`],
    ["LAST", "1"],
    ["ADDED", "a b"],
  ]);
  expect(editEnv("", new Map([["A", ""]]))).toBe("A=\n");
});
test("a comment never becomes a line of its own", () => {
  const text = print([{ name: "A", value: "1", comment: "one\rB=2\r\nC=3\nD=4" }], "env");
  expect(text).toBe("# one\n# B=2\n# C=3\n# D=4\nA=1\n");
});
