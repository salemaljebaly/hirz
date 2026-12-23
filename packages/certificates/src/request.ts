import { createPublicKey, type KeyObject, verify } from "node:crypto";
import { Attributes, CertificationRequest, CertificationRequestInfo } from "@peculiar/asn1-csr";
import { AsnConvert } from "@peculiar/asn1-schema";
import {
  Attribute,
  AttributeValue,
  BasicConstraints,
  ExtendedKeyUsage,
  Extensions,
  id_ce_basicConstraints,
  id_ce_extKeyUsage,
  id_ce_subjectAltName,
  SubjectAlternativeName,
} from "@peculiar/asn1-x509";
import { BadRequest, readingFrom, type Usage, usages } from "./authority";
import { bytesOf, der, extension, generalName, nameOf, pemOf, publicInfo, type Subject, subjectOf } from "./encode";
import { type Kind, kindOf, Signer } from "./kinds";
import { cleanName } from "./names";

const hashes: Record<string, string | null> = {
  "1.2.840.113549.1.1.11": "sha256",
  "1.2.840.113549.1.1.12": "sha384",
  "1.2.840.113549.1.1.13": "sha512",
  "1.2.840.10045.4.3.2": "sha256",
  "1.2.840.10045.4.3.3": "sha384",
  "1.2.840.10045.4.3.4": "sha512",
  "1.3.101.112": null,
};
/** Whether this key has signed this, by the name that the signature gives itself. */
export function signedBy(key: KeyObject, algorithm: string, bytes: Uint8Array, signature: ArrayBuffer) {
  const hash = hashes[algorithm];
  if (hash === undefined) return false;
  try {
    return verify(hash, bytes, key, new Uint8Array(signature));
  } catch {
    return false;
  }
}
const wellKnown = {
  extensions: "1.2.840.113549.1.9.14",
  password: "1.2.840.113549.1.9.7",
  machine: "1.3.6.1.4.1.311.21.20",
};
/** The first text in the facts about the client ([MS-WCCE] 2.2.2.7.4): a number, and then the name of the computer. */
function machineIn(bytes: Uint8Array) {
  const [, , , size = 0] = bytes;
  const at = 4 + size;
  const text = Buffer.from(bytes.subarray(at + 2, at + 2 + (bytes[at + 1] ?? 0))).toString();
  return bytes[at] === 0x0c ? cleanName(text) : undefined;
}
/** The host names, addresses and so on in an extension for names. Those of another kind are given back apart. */
export function namesIn(names: SubjectAlternativeName) {
  const found: string[] = [];
  let others = 0;
  for (const one of names) {
    const name = one.dNSName ?? one.iPAddress ?? one.rfc822Name ?? one.uniformResourceIdentifier;
    if (name === undefined) others++;
    else found.push(name);
  }
  return { names: found, others };
}
export const usagesIn = (purposes: ExtendedKeyUsage) =>
  (Object.keys(usages) as Usage[]).filter((name) => purposes.includes(usages[name]));

/** What somebody asks a certificate for, once it is proven that they have the private key. */
export type Request = {
  key: KeyObject;
  kind: Kind;
  subject: Subject;
  names: string[];
  usages: Usage[];
  /** What some old protocols let people in with. */
  password?: string;
  /** The computer that it was written on, which Windows tells beside the names. */
  machine?: string;
};
export const readRequest = (given: string | Uint8Array): Request =>
  readingFrom(() => requestIn(given), "This is not a request for a certificate in PEM.");
function requestIn(given: string | Uint8Array): Request {
  const request = AsnConvert.parse(bytesOf(given), CertificationRequest);
  const key = createPublicKey({
    key: Buffer.from(der(request.certificationRequestInfo.subjectPKInfo)),
    format: "der",
    type: "spki",
  });
  const kind = kindOf(key);
  if (!kind)
    throw new BadRequest("Its key has to be ECDSA P-256 or P-384, Ed25519, or RSA with 2048, 3072 or 4096 bits.");
  const { certificationRequestInfo: info, signature, signatureAlgorithm } = request;
  const content = new Uint8Array(request.certificationRequestInfoRaw ?? der(info));
  if (!signedBy(key, signatureAlgorithm.algorithm, content, signature))
    throw new BadRequest("The signature of this request is wrong, so nobody knows whose key it is.");
  const subject = subjectOf(info.subject);
  const names: string[] = [];
  let purposes: Usage[] = [];
  let password: string | undefined;
  let machine: string | undefined;
  for (const { type, values } of info.attributes) {
    if (type === wellKnown.password) password = AsnConvert.parse(values[0]!, AttributeValue).toString();
    if (type === wellKnown.machine) machine = machineIn(new Uint8Array(values[0]!));
    if (type !== wellKnown.extensions) continue;
    for (const { extnID, extnValue } of AsnConvert.parse(values[0]!, Extensions)) {
      if (extnID === id_ce_extKeyUsage) purposes = usagesIn(AsnConvert.parse(extnValue.buffer, ExtendedKeyUsage));
      if (extnID !== id_ce_subjectAltName) continue;
      const all = namesIn(AsnConvert.parse(extnValue.buffer, SubjectAlternativeName));
      if (all.others) throw new BadRequest("This request has a kind of name that no certificate of ours can have.");
      names.push(...all.names);
    }
  }
  const clean = names.map((name) => {
    const found = cleanName(name);
    if (!found) throw new BadRequest(`${name.slice(0, 100)} is not a name that a certificate can have.`);
    return found;
  });
  return {
    key,
    kind,
    subject,
    names: [...new Set(clean)],
    usages: purposes,
    ...(password !== undefined && { password }),
    ...(machine && { machine }),
  };
}

/** Asks somebody else to sign for a key of ours. `authority` asks to become one. */
export function writeRequest(
  key: string,
  subject: Subject,
  wanted: { names?: string[]; usages?: readonly Usage[]; authority?: boolean },
): string {
  const signer = new Signer(key);
  const { names = [], usages: purposes = [], authority } = wanted;
  const extensions = [
    ...(names.length ? [extension(id_ce_subjectAltName, new SubjectAlternativeName(names.map(generalName)))] : []),
    ...(purposes.length
      ? [extension(id_ce_extKeyUsage, new ExtendedKeyUsage(purposes.map((one) => usages[one])))]
      : []),
    ...(authority ? [extension(id_ce_basicConstraints, new BasicConstraints({ cA: true }), true)] : []),
  ];
  const content = new CertificationRequestInfo({
    subject: nameOf(subject),
    subjectPKInfo: publicInfo(signer.publicKey),
    attributes: new Attributes([
      new Attribute({ type: wellKnown.extensions, values: [der(new Extensions(extensions)).buffer] }),
    ]),
  });
  return pemOf(
    "CERTIFICATE REQUEST",
    der(
      new CertificationRequest({
        certificationRequestInfo: content,
        signatureAlgorithm: signer.algorithm,
        signature: signer.sign(der(content)).buffer,
      }),
    ),
  );
}
