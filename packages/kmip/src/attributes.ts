import { KmipError, type Tag, tags } from "./numbers";
import { Fields, type Item, structure, text, types } from "./ttlv";

/**
 * An attribute with its name. KMIP 1.x writes `Attribute { name, value }`, and
 * 2.x a field with a tag of its own. Both carry the same value, so inside
 * there is only one form.
 */
export type Attribute = { name: string; value: Item };

/**
 * Who sets it: the client whenever it likes, the client only when it makes the
 * key (`first`), or only we. `many` may stand there more than once.
 */
export type Setting = "ours" | "first" | "one" | "many";
const known = {
  "Unique Identifier": ["uniqueIdentifier", "text", "ours"],
  Name: ["name", "structure", "many"],
  "Object Type": ["objectType", "enumeration", "ours"],
  "Cryptographic Algorithm": ["cryptographicAlgorithm", "enumeration", "first"],
  "Cryptographic Length": ["cryptographicLength", "integer", "first"],
  "Cryptographic Parameters": ["cryptographicParameters", "structure", "many"],
  "Cryptographic Usage Mask": ["cryptographicUsageMask", "integer", "first"],
  Digest: ["digest", "structure", "ours"],
  "Operation Policy Name": ["operationPolicyName", "text", "first"],
  State: ["state", "enumeration", "ours"],
  "Initial Date": ["initialDate", "date", "ours"],
  "Activation Date": ["activationDate", "date", "one"],
  "Deactivation Date": ["deactivationDate", "date", "one"],
  "Destroy Date": ["destroyDate", "date", "ours"],
  "Compromise Occurrence Date": ["compromiseOccurrenceDate", "date", "ours"],
  "Compromise Date": ["compromiseDate", "date", "ours"],
  "Revocation Reason": ["revocationReason", "structure", "ours"],
  "Object Group": ["objectGroup", "text", "many"],
  Link: ["link", "structure", "many"],
  "Contact Information": ["contactInformation", "text", "one"],
  "Last Change Date": ["lastChangeDate", "date", "ours"],
  "Alternative Name": ["alternativeName", "structure", "many"],
  Description: ["description", "text", "one"],
  Comment: ["comment", "text", "one"],
  Sensitive: ["sensitive", "boolean", "one"],
  Extractable: ["extractable", "boolean", "one"],
} as const satisfies Record<string, [Tag, keyof typeof types, Setting]>;
type Known = keyof typeof known;
/** Which attributes came after 1.0, so an older client is not sent what it cannot read. */
const since: Partial<Record<Known, number>> = {
  "Alternative Name": 1.2,
  Description: 1.4,
  Comment: 1.4,
  Sensitive: 1.4,
  Extractable: 1.4,
};
const byTag = new Map<number, string>(Object.entries(known).map(([name, [tag]]) => [tags[tag], name]));
const isKnown = (name: string): name is Known => Object.hasOwn(known, name);
/** Own attributes of a client: `x-…` in 1.x, and any name of its vendor in 2.x. */
const isOwn = (name: string) => /^x-/i.test(name);

export type Version = { major: number; minor: number };
export const versions: Version[] = [
  { major: 2, minor: 1 },
  { major: 2, minor: 0 },
  ...[4, 3, 2, 1, 0].map((minor) => ({ major: 1, minor })),
];
const speaks = ({ major, minor }: Version, name: string) => !isKnown(name) || (since[name] ?? 1) <= major + minor / 10;

export const settingOf = (name: string): Setting => {
  if (isKnown(name)) return known[name][2];
  if (isOwn(name)) return "many";
  throw new KmipError("invalidField", `There is no attribute ${name.slice(0, 80)} here. Your own begin with x-.`);
};
const named = (name: string, { type, value }: Item): Attribute => {
  settingOf(name);
  if (isKnown(name) && type !== types[known[name][1]])
    throw new KmipError("invalidField", `The attribute ${name} has another type than it should.`);
  return { name, value: { tag: isKnown(name) ? tags[known[name][0]] : tags.attributeValue, type, value } };
};
export const attribute = (name: Known | `x-${string}`, value: Item): Attribute => named(name, value);

/** One attribute as a client wrote it, in either form. */
export function readAttribute(item: Item): Attribute {
  if (item.tag !== tags.attribute) {
    const name = byTag.get(item.tag);
    if (!name) throw new KmipError("invalidField", "There is an attribute here that this server does not know.");
    return named(name, item);
  }
  const fields = new Fields(item);
  const [value] = fields.all("attributeValue");
  const name = fields.need(fields.text("attributeName"), "attributeName");
  if (!value) throw new KmipError("missingData", `The attribute ${name.slice(0, 80)} has no value.`);
  // 2.x names the vendor beside its own attributes, and 1.x begins them with x-.
  return named(fields.has("vendorIdentification") && !isOwn(name) ? `x-${name}` : name, value);
}
/** Everything that a request says about a key, wherever its version of the protocol writes it. */
export const attributesIn = (payload: Fields): Attribute[] =>
  [
    ...payload.all("attribute"),
    ...payload.all("templateAttribute").flatMap((one) => new Fields(one).all("attribute")),
    ...payload.in("attributes").items,
  ].map(readAttribute);

export function writeAttributes(attributes: Attribute[], version: Version): Item[] {
  const readable = attributes.filter(({ name }) => speaks(version, name));
  if (version.major > 1)
    return [
      structure(
        "attributes",
        ...readable.map(({ name, value }) =>
          isKnown(name)
            ? value
            : structure("attribute", text("vendorIdentification", "x"), text("attributeName", name.slice(2)), {
                ...value,
                tag: tags.attributeValue,
              }),
        ),
      ),
    ];
  const seen = new Map<string, number>();
  return readable.map(({ name, value }) => {
    const index = seen.get(name) ?? 0;
    seen.set(name, index + 1);
    return structure(
      "attribute",
      text("attributeName", name),
      index > 0 && { tag: tags.attributeIndex, type: types.integer, value: index },
      { ...value, tag: tags.attributeValue },
    );
  });
}
/** The names that a client asks for. None means all. */
export const namesIn = (payload: Fields): string[] => [
  ...payload.all("attributeName").map(({ value }) => String(value)),
  ...payload.all("attributeReference").map((one) => {
    if (one.type === types.enumeration) return byTag.get(one.value as number) ?? "";
    const fields = new Fields(one);
    const name = fields.need(fields.text("attributeName"), "attributeName");
    return isKnown(name) || isOwn(name) ? name : `x-${name}`;
  }),
];
export const writeNames = (names: string[], version: Version): Item[] => {
  const readable = [...new Set(names)].filter((name) => speaks(version, name));
  if (version.major === 1) return readable.map((name) => text("attributeName", name));
  return readable.map((name) =>
    isKnown(name)
      ? { tag: tags.attributeReference, type: types.enumeration, value: tags[known[name][0]] }
      : structure("attributeReference", text("vendorIdentification", "x"), text("attributeName", name.slice(2))),
  );
};
