import { expect, test } from "bun:test";
import { prepare, reader } from "./prepare";
import { empty, type Found, show } from "./tree";

const found = (secrets: Found["secrets"], more: Partial<Found> = {}): Found => ({
  ...empty("Shop"),
  environments: [...new Set(secrets.map(({ environment }) => environment))].map((slug) => ({ slug, name: slug })),
  secrets,
  ...more,
});
const secret = (name: string, value = "x", path = "/", environment = "dev") => ({ environment, path, name, value });
const names = (tree: ReturnType<typeof prepare>) => tree.secrets.map(show);

test("names that become the same stay two, and names that fit keep theirs", () => {
  const tree = prepare(
    found([
      secret("a b", "1"),
      secret("a_b", "2"),
      secret("a:b", "3"),
      secret("N", "4", "/x.y"),
      secret("N", "5", "/x_y"),
      secret("N", "6", "/", "Dev"),
      secret("N", "7", "/", "تجربة"),
    ]),
  );
  expect(tree.secrets.map((one) => `${show(one)}=${one.value}`).sort()).toEqual([
    "dev-2:/N=6",
    "dev:/a_b=2",
    "dev:/a_b_2=1",
    "dev:/a_b_3=3",
    "dev:/x_y/N=5",
    "dev:/x_y_2/N=4",
    "x:/N=7",
  ]);
  expect(new Set(names(tree)).size).toBe(7);
  expect(tree.renamed).toHaveLength(5);
});

test("without references every sign means itself", () => {
  const texts = ["${A}", "$${A}", "a$b", "${A", "${ A }", "$$$${A}${B}", "{A}", "${${A}}"];
  const tree = prepare(found([secret("A", "a"), ...texts.map((text, i) => secret(`T${i}`, text))]));
  const { value } = reader(tree);
  expect(tree.secrets.slice(1).map((one) => value(one))).toEqual(texts);
});

test("what the other tool gives an application decides, not how it is written", () => {
  const reference: Found["reference"] = (name, from) => ({ ...from, name });
  const tree = prepare(
    found(
      [
        { ...secret("A", "1"), reads: "1" },
        { ...secret("GOOD", "${A}!"), reads: "1!" },
        // The other tool knows a trick that we do not.
        { ...secret("TRICK", "${A}"), reads: "one" },
        { ...secret("AFTER", "${TRICK}"), reads: "one" },
        { ...secret("LOOP", "${LOOP}"), reads: "${LOOP}" },
      ],
      { reference },
    ),
  );
  const { value } = reader(tree);
  expect(Object.fromEntries(tree.secrets.map((one) => [one.name, value(one)]))).toEqual({
    A: "1",
    GOOD: "1!",
    TRICK: "one",
    AFTER: "one",
    LOOP: "${LOOP}",
  });
  expect(tree.leftovers.map(({ name }) => name)).toContain("dev:/TRICK");
});

test("a chosen environment comes alone, and what it needed from others becomes a value", () => {
  const all = found(
    [
      { ...secret("KEY", "k", "/db", "staging"), reads: "k" },
      { ...secret("URL", "a/${staging.KEY}", "/", "production"), reads: "a/k" },
    ],
    {
      imports: [{ environment: "production", path: "/", from: [{ environment: "staging", path: "/db" }] }],
      reference: () => secret("KEY", "", "/db", "staging"),
    },
  );
  expect(prepare(all).secrets.map(({ value }) => value)).toEqual(["a/${staging.db.KEY}", "k"]);
  const tree = prepare(all, { production: "prod" });
  expect(tree).toMatchObject({ environments: [{ slug: "prod" }], imports: [], secrets: [{ value: "a/k" }] });
  expect(tree.leftovers.map(({ kind }) => kind)).toEqual(["import", "reference"]);
});
