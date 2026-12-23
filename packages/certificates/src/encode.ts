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
