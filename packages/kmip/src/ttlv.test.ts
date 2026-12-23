import { expect, test } from "bun:test";
import { attribute, readAttribute, writeAttributes } from "./attributes";
import { tags } from "./numbers";
import { date, decode, encode, enumeration, type Item, integer, Messages, structure, text, types } from "./ttlv";

/** The examples that stand in the standard itself, in section 9.1.2 of KMIP 1.4. */
const examples: [Omit<Item, "tag">, string][] = [
  [{ type: types.integer, value: 8 }, "42 00 20 | 02 | 00 00 00 04 | 00 00 00 08 00 00 00 00"],
  [{ type: types.longInteger, value: 123456789000000000n }, "42 00 20 | 03 | 00 00 00 08 | 01 B6 9B 4B A5 74 92 00"],
  [
    { type: types.bigInteger, value: Buffer.from("0000000003FD35EB6BC2DF4618080000", "hex") },
    "42 00 20 | 04 | 00 00 00 10 | 00 00 00 00 03 FD 35 EB 6B C2 DF 46 18 08 00 00",
  ],
  [{ type: types.enumeration, value: 255 }, "42 00 20 | 05 | 00 00 00 04 | 00 00 00 FF 00 00 00 00"],
  [{ type: types.boolean, value: true }, "42 00 20 | 06 | 00 00 00 08 | 00 00 00 00 00 00 00 01"],
  [
    { type: types.text, value: "Hello World" },
    "42 00 20 | 07 | 00 00 00 0B | 48 65 6C 6C 6F 20 57 6F 72 6C 64 00 00 00 00 00",
  ],
  [{ type: types.bytes, value: Buffer.from([1, 2, 3]) }, "42 00 20 | 08 | 00 00 00 03 | 01 02 03 00 00 00 00 00"],
  [
    { type: types.date, value: new Date("2008-03-14T11:56:40Z") },
    "42 00 20 | 09 | 00 00 00 08 | 00 00 00 00 47 DA 67 F8",
  ],
  [{ type: types.interval, value: 864000 }, "42 00 20 | 0A | 00 00 00 04 | 00 0D 2F 00 00 00 00 00"],
  [
    {
      type: types.structure,
      value: [
        { tag: 0x420004, type: types.enumeration, value: 254 },
        { tag: 0x420005, type: types.integer, value: 255 },
      ],
    },
    "42 00 20 | 01 | 00 00 00 20 | 42 00 04 | 05 | 00 00 00 04 | 00 00 00 FE 00 00 00 00 | 42 00 05 | 02 | 00 00 00 04 | 00 00 00 FF 00 00 00 00",
  ],
];
test("writes and reads what the standard shows", () => {
  for (const [value, bytes] of examples) {
    const item = { tag: 0x420020, ...value } as Item;
    const wire = Buffer.from(bytes.replace(/[ |]/g, ""), "hex");
    expect(encode(item)).toEqual(wire);
    expect(decode(wire)).toEqual(item);
  }
});
test("messages are cut out of a stream, wherever it is cut", () => {
  const one = encode(structure("requestMessage", integer("batchCount", 1)));
  const two = encode(structure("requestMessage", text("comment", "second")));
  const all = Buffer.concat([one, two]);
  for (let size = 1; size <= all.length; size++) {
    const messages = new Messages(1000);
    const found: Buffer[] = [];
    for (let i = 0; i < all.length; i += size) found.push(...messages.add(all.subarray(i, i + size)));
    expect(found).toEqual([one, two]);
  }
  expect(() => [...new Messages(20).add(two)]).toThrow("too long");
});
test("an attribute is the same in both forms, and an older version is not sent what it does not know", () => {
  const all = [
    attribute("State", enumeration("state", 2)),
    attribute("Initial Date", date("initialDate", new Date(1e12))),
    attribute("x-room", text("attributeValue", "12")),
    attribute("Comment", text("comment", "since 1.4")),
  ];
  const [old, middle, now] = [
    { major: 1, minor: 0 },
    { major: 1, minor: 4 },
    { major: 2, minor: 1 },
  ].map((version) => {
    const written = writeAttributes(all, version);
    const items = version.major === 1 ? written : (written[0]!.value as Item[]);
    return items.map((item) => readAttribute(decode(encode(item))));
  });
  expect([old, middle, now]).toEqual([all.slice(0, 3), all, all]);
  expect(() => readAttribute(integer("batchCount", 1))).toThrow("does not know");
  expect(() => readAttribute({ tag: tags.state, type: types.text, value: "2" })).toThrow("another type");
});
