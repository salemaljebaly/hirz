import { expect, test } from "bun:test";
import { template } from "./index";

const values = { DB_URL: "postgres://a:b@c/d", KEY: 'it\'s "x"\nnext', EMPTY: "" };
const made = (source: string) => template(source)(values);

test("a value goes where its name stands, fitted into the file around it", () => {
  expect(made("url={{ DB_URL }}\n")).toBe("url=postgres://a:b@c/d\n");
  expect(made('{"key": {{ KEY | json }}}')).toBe(JSON.stringify({ key: values.KEY }).replace(":", ": "));
  expect(made("KEY={{KEY|shell}}")).toBe(`KEY='it'\\''s "x"\nnext'`);
  expect(made("{{ KEY | base64 }}")).toBe(Buffer.from(values.KEY).toString("base64"));
  expect(made('{{ EMPTY }}|{{ NOT_THERE ? "no" | base64 }}|{{ EMPTY ? "unused" }}')).toBe("|bm8=|");
  expect(made("\\{{ DB_URL }}")).toBe("{{ DB_URL }}");
});
test("each repeats its part for every secret, in one order", () => {
  expect(made("{{ each -}}\n{{ name }}={{ value | json }}\n{{ end -}}\nend\n")).toBe(
    `DB_URL="postgres://a:b@c/d"\nEMPTY=""\nKEY=${JSON.stringify(values.KEY)}\nend\n`,
  );
});
test("what is wrong is said with its line, and a value is never read as a template", () => {
  expect(() => made("a\n{{ NOT_THERE }}")).toThrow("Line 2: there is no secret NOT_THERE.");
  expect(() => template("a\n\n{{ KEY | shout }}")).toThrow("Line 3: there is no filter shout.");
  expect(() => template("{{ each }}{{ name }}")).toThrow("this each has no end");
  expect(() => template("{{ two words }}")).toThrow("is not a name");
  expect(template("{{ A }}")({ A: "{{ B }}" })).toBe("{{ B }}");
  expect(template('{{ A }}{{ B ? "" }}').names).toEqual(["A", "B"]);
});
