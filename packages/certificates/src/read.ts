import { createPublicKey, X509Certificate } from "node:crypto";
import { AsnConvert, OctetString } from "@peculiar/asn1-schema";
import {
  AuthorityKeyIdentifier,
  BasicConstraints,
  Certificate,
  ExtendedKeyUsage,
  type GeneralName,
  id_ce_authorityKeyIdentifier,
  id_ce_basicConstraints,
  id_ce_extKeyUsage,
  id_ce_nameConstraints,
  id_ce_subjectAltName,
  NameConstraints,
  SubjectAlternativeName,
} from "@peculiar/asn1-x509";
import { BadRequest, type Usage } from "./authority";
import { bytesOf, der, pemOf, type Subject, subjectOf } from "./encode";
import { type Kind, kindOf } from "./kinds";
import { cleanLimit, cleanName, type Limits } from "./names";
import { namesIn, signedBy, usagesIn } from "./request";

export type Seen = {
  pem: string;
  subject: Subject;
  issuer: Subject;
  names: string[];
  /** In small letters, the way we keep it. */
  serial: string;
  fingerprint: string;
  from: Date;
  until: Date;
  /** Nothing when the key is of a kind that we do not make. */
  kind: Kind | undefined;
  /** What its key is called, also when we do not make such keys. */
  keyTitle: string;
  usages: Usage[];
  authority: ({ pathLength: number | null } & Limits) | null;
  selfSigned: boolean;
};
function limitsIn(bytes: ArrayBuffer | undefined): Limits {
  const { permittedSubtrees = [], excludedSubtrees = [] } = bytes ? AsnConvert.parse(bytes, NameConstraints) : {};
  const all = (trees: Iterable<{ base: GeneralName }>) =>
    [...trees].flatMap(({ base }) => {
      const mail = base.rfc822Name && (base.rfc822Name.includes("@") ? undefined : `@${base.rfc822Name}`);
      return cleanLimit(base.dNSName ?? base.iPAddress ?? mail ?? "") ?? [];
    });
  return { permitted: all(permittedSubtrees), excluded: all(excludedSubtrees) };
}
export function readCertificate(given: string | Uint8Array): Seen {
  let certificate: Certificate;
  let seen: X509Certificate;
  const bytes = bytesOf(given);
  try {
    certificate = AsnConvert.parse(bytes, Certificate);
    seen = new X509Certificate(bytes);
  } catch {
    throw new BadRequest("This is not a certificate in PEM.");
  }
  const { tbsCertificate: content } = certificate;
  const part = (id: string) => content.extensions?.find(({ extnID }) => extnID === id)?.extnValue.buffer;
  const [names, purposes, basic] = [part(id_ce_subjectAltName), part(id_ce_extKeyUsage), part(id_ce_basicConstraints)];
  const limits = part(id_ce_nameConstraints);
  const constraints = basic && AsnConvert.parse(basic, BasicConstraints);
  const { publicKey: key } = seen;
  const { modulusLength, namedCurve } = key.asymmetricKeyDetails ?? {};
  return {
    pem: pemOf("CERTIFICATE", bytes),
    subject: subjectOf(content.subject),
    issuer: subjectOf(content.issuer),
    names: names ? namesIn(AsnConvert.parse(names, SubjectAlternativeName)).names.map((n) => cleanName(n) ?? n) : [],
    serial: Buffer.from(content.serialNumber).toString("hex"),
    fingerprint: seen.fingerprint256,
    from: content.validity.notBefore.getTime(),
    until: content.validity.notAfter.getTime(),
    kind: kindOf(key),
    keyTitle: [key.asymmetricKeyType?.toUpperCase(), modulusLength ?? namedCurve].filter(Boolean).join(" "),
    usages: purposes ? usagesIn(AsnConvert.parse(purposes, ExtendedKeyUsage)) : [],
    authority: constraints?.cA ? { pathLength: constraints.pathLenConstraint ?? null, ...limitsIn(limits) } : null,
    selfSigned: seen.checkIssued(seen) && seen.verify(key),
  };
}

/** Every certificate of a file, in the order it has them. */
export const certificatesIn = (text: string) =>
  [...text.matchAll(/-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/g)].map(([one]) => readCertificate(one));

/** Whether the first one was really signed by the second. */
export function issuedBy(certificate: string, authority: string) {
  const [one, above] = [AsnConvert.parse(bytesOf(certificate), Certificate), bytesOf(authority)];
  const [seen, issuer] = [new X509Certificate(bytesOf(certificate)), new X509Certificate(above)];
  if (!seen.checkIssued(issuer)) return false;
  const content = der(one.tbsCertificate);
  return (
    signedBy(issuer.publicKey, one.signatureAlgorithm.algorithm, content, one.signatureValue) ||
    seen.verify(issuer.publicKey)
  );
}
/** Whether a private key and a certificate are two halves of one thing. */
export function belongs(key: string, certificate: string) {
  try {
    return createPublicKey(key).equals(new X509Certificate(certificate).publicKey);
  } catch {
    return false;
  }
}

const id_pe_acmeIdentifier = "1.3.6.1.5.5.7.1.31";
/** What a server shows to prove with TLS that a name is its own (RFC 8737): the name, and the hash of what it was given. */
export function nameProofIn(bytes: Uint8Array): { names: string[]; proof: Buffer } | undefined {
  const { extensions = [] } = AsnConvert.parse(bytes, Certificate).tbsCertificate;
  const part = (id: string) => extensions.find(({ extnID }) => extnID === id);
  const [names, proof] = [part(id_ce_subjectAltName), part(id_pe_acmeIdentifier)];
  if (!names || !proof?.critical) return;
  const { names: found, others } = namesIn(AsnConvert.parse(names.extnValue.buffer, SubjectAlternativeName));
  return others
    ? undefined
    : { names: found, proof: Buffer.from(AsnConvert.parse(proof.extnValue.buffer, OctetString).buffer) };
}
/** How a client names a certificate when it asks when to renew (RFC 9773). */
export function renewalName(certificate: string) {
  const { extensions = [], serialNumber } = AsnConvert.parse(bytesOf(certificate), Certificate).tbsCertificate;
  const above = extensions.find(({ extnID }) => extnID === id_ce_authorityKeyIdentifier);
  const key = above && AsnConvert.parse(above.extnValue.buffer, AuthorityKeyIdentifier).keyIdentifier;
  return key && [key.buffer, serialNumber].map((part) => Buffer.from(part).toString("base64url")).join(".");
}
