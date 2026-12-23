import type { KeyObject } from "node:crypto";
import { AsnConvert, OctetString } from "@peculiar/asn1-schema";
import {
  AttributeTypeAndValue,
  AttributeValue,
  Extension,
  GeneralName,
  Name,
  RelativeDistinguishedName,
  SubjectPublicKeyInfo,
} from "@peculiar/asn1-x509";
import { typeOf } from "./names";

export const der = (value: object) => new Uint8Array(AsnConvert.serialize(value));
/** One after the other, the way ASN.1 has them. For the few parts that nobody has written a schema for. */
export const written = (tag: number, ...parts: Uint8Array[]) => {
  const inner = Buffer.concat(parts);
  const { length } = inner;
  const size = length < 128 ? [length] : length < 256 ? [0x81, length] : [0x82, length >> 8, length & 255];
  return new Uint8Array(Buffer.concat([Buffer.from([tag, ...size]), inner]));
};
export type Part = {
  tag: number;
  content: Buffer;
  /** What is in it, when it has parts. */
  readonly parts: Part[];
  /** What it says when it is an object identifier. */
  readonly id: string;
  /** What it holds when it is an octet string, also one that comes in pieces. */
  readonly octets: Buffer;
};
/** The other way round: what stands one after the other. In BER a part may end with two zeros instead of a length. */
export const partsOf = (bytes: Buffer): Part[] => readParts(bytes, 0, false).found;
function readParts(bytes: Buffer, from: number, open: boolean, depth = 0) {
  const found: Part[] = [];
  const damaged = () => new RangeError("This is not ASN.1.");
  if (depth > 50) throw damaged();
  let at = from;
  while (at < bytes.length) {
    const tag = bytes[at]!;
    let length = bytes[at + 1];
    if (length === undefined) throw damaged();
    at += 2;
    if (open && !tag && !length) return { found, end: at };
    let content: Buffer;
    if (length === 0x80) {
      const { end } = readParts(bytes, at, true, depth + 1);
      content = bytes.subarray(at, end - 2);
      at = end;
    } else {
      if (length > 127) {
        const size = length & 127;
        if (size > 4 || at + size > bytes.length) throw damaged();
        length = bytes.readUIntBE(at, size);
        at += size;
      }
      if (at + length > bytes.length) throw damaged();
      content = bytes.subarray(at, (at += length));
    }
    found.push({
      tag,
      content,
      get parts() {
        return partsOf(content);
      },
      get id() {
        return idIn(content);
      },
      get octets() {
        return tag & 0x20 ? Buffer.concat(partsOf(content).map(({ octets }) => octets)) : content;
      },
    });
  }
  if (open) throw damaged();
  return { found, end: at };
}
function idIn(bytes: Buffer) {
  const numbers: number[] = [];
  let next = 0;
  for (const byte of bytes) {
    next = next * 128 + (byte & 127);
    if (byte & 128) continue;
    numbers.push(next);
    next = 0;
  }
  const [first = 0, ...rest] = numbers;
  const top = Math.min(2, Math.floor(first / 40));
  return [top, first - top * 40, ...rest].join(".");
}
export const pemOf = (tag: string, bytes: Uint8Array) =>
  `-----BEGIN ${tag}-----\n${Buffer.from(bytes)
    .toString("base64")
    .match(/.{1,64}/g)!
    .join("\n")}\n-----END ${tag}-----\n`;
/** The first block of a PEM text, or the bytes themselves when they are no text. */
export const bytesOf = (given: string | Uint8Array): Uint8Array => {
  if (typeof given !== "string") return given;
  const [, inner] = /-----BEGIN [^-]+-----([^-]+)-----END/.exec(given) ?? [];
  return Buffer.from(inner ?? given, "base64");
};

/** Who a certificate is for or from. Only the common name has to be there. */
export type Subject = {
  commonName?: string | undefined;
  organization?: string | undefined;
  unit?: string | undefined;
  locality?: string | undefined;
  state?: string | undefined;
  country?: string | undefined;
};
const attributes: [keyof Subject, string][] = [
  ["country", "2.5.4.6"],
  ["state", "2.5.4.8"],
  ["locality", "2.5.4.7"],
  ["organization", "2.5.4.10"],
  ["unit", "2.5.4.11"],
  ["commonName", "2.5.4.3"],
];
export const nameOf = (subject: Subject) =>
  new Name(
    attributes.flatMap(([field, type]) => {
      const text = subject[field];
      const value = new AttributeValue(field === "country" ? { printableString: text! } : { utf8String: text! });
      return text ? [new RelativeDistinguishedName([new AttributeTypeAndValue({ type, value })])] : [];
    }),
  );
export const subjectOf = (name: Name): Subject => {
  const known = new Map(attributes.map(([field, type]) => [type, field]));
  const found: Subject = {};
  for (const set of name)
    for (const { type, value } of set) {
      const field = known.get(type);
      if (field) found[field] = value.toString();
    }
  return found;
};
export const extension = (extnID: string, value: object, critical = false) =>
  new Extension({ extnID, critical, extnValue: new OctetString(der(value)) });
export const generalName = (name: string) => {
  const type = typeOf(name);
  return new GeneralName(
    type === "ip"
      ? { iPAddress: name }
      : type === "url"
        ? { uniformResourceIdentifier: name }
        : type === "email"
          ? { rfc822Name: name }
          : { dNSName: name },
  );
};
export const publicInfo = (key: KeyObject) =>
  AsnConvert.parse(key.export({ type: "spki", format: "der" }), SubjectPublicKeyInfo);
