import { createHash } from "node:crypto";
import {
  BasicOCSPResponse,
  type CertID,
  CertStatus,
  id_pkix_ocsp_basic,
  id_pkix_ocsp_nonce,
  KeyHash,
  Nonce,
  OCSPRequest,
  OCSPResponse,
  OCSPResponseStatus,
  ResponderID,
  ResponseBytes,
  ResponseData,
  RevokedInfo,
  SingleResponse,
} from "@peculiar/asn1-ocsp";
import { AsnConvert, OctetString } from "@peculiar/asn1-schema";
import {
  AuthorityKeyIdentifier,
  Certificate,
  CertificateList,
  CRLNumber,
  CRLReason,
  CRLReasons,
  type Extension,
  id_ce_authorityKeyIdentifier,
  id_ce_cRLNumber,
  id_ce_cRLReasons,
  KeyIdentifier,
  RevokedCertificate,
  TBSCertList,
  Time,
  Version,
} from "@peculiar/asn1-x509";
import { type Authority, BadRequest } from "./authority";
import { bytesOf, der, extension, publicInfo } from "./encode";

/** Why a certificate was taken back, in the words of RFC 5280. */
export const reasons = {
  unspecified: CRLReasons.unspecified,
  keyCompromise: CRLReasons.keyCompromise,
  authorityCompromise: CRLReasons.cACompromise,
  affiliationChanged: CRLReasons.affiliationChanged,
  superseded: CRLReasons.superseded,
  cessationOfOperation: CRLReasons.cessationOfOperation,
  privilegeWithdrawn: CRLReasons.privilegeWithdrawn,
} as const;
export type Reason = keyof typeof reasons;
export type Revoked = { serial: string; at: Date; reason: Reason };

const seconds = (date: Date) => new Date(Math.floor(date.getTime() / 1000) * 1000);
const serialBytes = (serial: string) => new Uint8Array(Buffer.from(serial, "hex")).buffer;

/** The list that everybody can fetch. Its number has to go up with each new one. */
export function revocationList(
  { name, keyId, signer }: Authority,
  { number, revoked, until }: { number: number; revoked: Revoked[]; until: Date },
): Uint8Array {
  const content = new TBSCertList({
    version: Version.v2,
    signature: signer.algorithm,
    issuer: name,
    thisUpdate: new Time(seconds(new Date())),
    nextUpdate: new Time(seconds(until)),
    // An empty list has no list at all.
    ...(revoked.length && {
      revokedCertificates: revoked.map(
        ({ serial, at, reason }) =>
          new RevokedCertificate({
            userCertificate: serialBytes(serial),
            revocationDate: new Time(seconds(at)),
            ...(reason !== "unspecified" && {
              crlEntryExtensions: [extension(id_ce_cRLReasons, new CRLReason(reasons[reason]))],
            }),
          }),
      ),
    }),
    crlExtensions: [
      extension(id_ce_authorityKeyIdentifier, new AuthorityKeyIdentifier({ keyIdentifier: new KeyIdentifier(keyId) })),
      extension(id_ce_cRLNumber, new CRLNumber(number)),
    ],
  });
  return der(
    new CertificateList({
      tbsCertList: content,
      signatureAlgorithm: signer.algorithm,
      signature: signer.sign(der(content)).buffer,
    }),
  );
}

/** What somebody wants to know about: the numbers of certificates, and a word of their own that has to come back. */
export type Question = { about: CertID[]; nonce?: Extension };
const refusal = (responseStatus: OCSPResponseStatus) => der(new OCSPResponse({ responseStatus }));
/** Answers that need no signature, because they say nothing about a certificate. */
export const noAnswer = {
  malformed: refusal(OCSPResponseStatus.malformedRequest),
  unavailable: refusal(OCSPResponseStatus.tryLater),
};
export function readQuestion(bytes: Uint8Array): Question {
  let request: OCSPRequest;
  try {
    request = AsnConvert.parse(bytes, OCSPRequest);
  } catch {
    throw new BadRequest("This is not a question about certificates.");
  }
  const { requestList, requestExtensions = [] } = request.tbsRequest;
  const about = requestList.map(({ reqCert }) => reqCert);
  if (!about.length || about.length > 20) throw new BadRequest("Ask about one to twenty certificates at a time.");
  const nonce = requestExtensions.find(({ extnID }) => extnID === id_pkix_ocsp_nonce);
  // RFC 9654: what is longer is not a nonce any more.
  const known = nonce && AsnConvert.parse(nonce.extnValue.buffer, Nonce).byteLength <= 128;
  return { about, ...(known && { nonce }) };
}
export const serialsOf = ({ about }: Question) => about.map((one) => Buffer.from(one.serialNumber).toString("hex"));

const hashes: Record<string, string> = { "1.3.14.3.2.26": "sha1", "2.16.840.1.101.3.4.2.1": "sha256" };
/** `look` gives nothing for a number that this authority never signed. */
export function answerQuestion(
  { certificate, name, signer }: Authority,
  { about, nonce }: Question,
  look: (serial: string) => "good" | Revoked | undefined,
  until: Date,
): Uint8Array {
  const now = seconds(new Date());
  const key = new Uint8Array(publicInfo(signer.publicKey).subjectPublicKey);
  const same = (algorithm: string, bytes: Uint8Array, given: OctetString) => {
    const hash = hashes[algorithm];
    return !!hash && createHash(hash).update(bytes).digest().equals(Buffer.from(given.buffer));
  };
  const statusOf = (id: CertID) => {
    const { algorithm } = id.hashAlgorithm;
    const ours = same(algorithm, der(name), id.issuerNameHash) && same(algorithm, key, id.issuerKeyHash);
    const found = ours ? look(Buffer.from(id.serialNumber).toString("hex")) : undefined;
    if (!found) return new CertStatus({ unknown: null });
    if (found === "good") return new CertStatus({ good: null });
    return new CertStatus({
      revoked: new RevokedInfo({
        revocationTime: seconds(found.at),
        revocationReason: new CRLReason(reasons[found.reason]),
      }),
    });
  };
  const content = new ResponseData({
    responderID: new ResponderID({ byKey: new KeyHash(createHash("sha1").update(key).digest()) }),
    producedAt: now,
    responses: about.map(
      (certID) =>
        new SingleResponse({ certID, certStatus: statusOf(certID), thisUpdate: now, nextUpdate: seconds(until) }),
    ),
    ...(nonce && { responseExtensions: [nonce] }),
  });
  const basic = new BasicOCSPResponse({
    tbsResponseData: content,
    signatureAlgorithm: signer.algorithm,
    signature: signer.sign(der(content)).buffer,
    certs: [AsnConvert.parse(bytesOf(certificate), Certificate)],
  });
  return der(
    new OCSPResponse({
      responseStatus: OCSPResponseStatus.successful,
      responseBytes: new ResponseBytes({ responseType: id_pkix_ocsp_basic, response: new OctetString(der(basic)) }),
    }),
  );
}
