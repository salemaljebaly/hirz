import { createHash, createPublicKey } from "node:crypto";
import { type EnvelopeCipher, lockFor, unlock } from "@hirz/crypto";
import {
  Attribute,
  CertificateChoices,
  CertificateSet,
  ContentInfo,
  DigestAlgorithmIdentifiers,
  EncapsulatedContent,
  EncapsulatedContentInfo,
  EncryptedContent,
  EncryptedContentInfo,
  EnvelopedData,
  IssuerAndSerialNumber,
  id_aes128_CBC,
  id_aes256_CBC,
  id_data,
  id_envelopedData,
  id_signedData,
  KeyTransRecipientInfo,
  RecipientIdentifier,
  RecipientInfo,
  RecipientInfos,
  SignedData,
  SignerIdentifier,
  SignerInfo,
  SignerInfos,
} from "@peculiar/asn1-cms";
import { AsnConvert, OctetString } from "@peculiar/asn1-schema";
import { AlgorithmIdentifier, Certificate } from "@peculiar/asn1-x509";
import { BadRequest, readingFrom } from "./authority";
import { bytesOf, der, pemOf, written } from "./encode";
import { Signer } from "./kinds";
import { signedBy } from "./request";

/** CMS (RFC 5652), as far as the protocols for certificates need it. */
const ids = {
  contentType: "1.2.840.113549.1.9.3",
  digest: "1.2.840.113549.1.9.4",
  rsa: "1.2.840.113549.1.1.1",
  ec: "1.2.840.10045.2.1",
};
/** That the content is just data, as an object identifier. */
const dataType = new Uint8Array([6, 9, 42, 134, 72, 134, 247, 13, 1, 7, 1]);
const nothing = new Uint8Array([5, 0]).buffer;
const octets = (bytes: Uint8Array) => new OctetString(new Uint8Array(bytes));
const hashes: Record<string, "sha256" | "sha384" | "sha512"> = {
  "2.16.840.1.101.3.4.2.1": "sha256",
  "2.16.840.1.101.3.4.2.2": "sha384",
  "2.16.840.1.101.3.4.2.3": "sha512",
};
const sha256 = () => new AlgorithmIdentifier({ algorithm: Object.keys(hashes)[0]!, parameters: nothing });
/** The names of a signature that say only the kind of key, and what they mean with each hash. */
const together: Record<string, Record<string, string>> = {
  [ids.rsa]: {
    sha256: "1.2.840.113549.1.1.11",
    sha384: "1.2.840.113549.1.1.12",
    sha512: "1.2.840.113549.1.1.13",
  },
  [ids.ec]: { sha256: "1.2.840.10045.4.3.2", sha384: "1.2.840.10045.4.3.3", sha512: "1.2.840.10045.4.3.4" },
};
const ciphers: Record<string, EnvelopeCipher> = { [id_aes128_CBC]: "aes-128-cbc", [id_aes256_CBC]: "aes-256-cbc" };
const cipherIds = { "aes-128-cbc": id_aes128_CBC, "aes-256-cbc": id_aes256_CBC };

const parsed = (pem: string) => AsnConvert.parse(bytesOf(pem), Certificate);
const setOf = (pems: string[]) =>
  new CertificateSet(pems.map((pem) => new CertificateChoices({ certificate: parsed(pem) })));
const named = (pem: string) => {
  const { issuer, serialNumber } = parsed(pem).tbsCertificate;
  return new IssuerAndSerialNumber({ issuer, serialNumber });
};

/** Certificates in one file and nothing else (PKCS #7), the way EST, SCEP and Windows hand them out. */
export const bundleOf = (pems: string[]) =>
  der(
    new ContentInfo({
      contentType: id_signedData,
      content: der(
        new SignedData({
          version: 1,
          digestAlgorithms: new DigestAlgorithmIdentifiers(),
          encapContentInfo: new EncapsulatedContentInfo({ eContentType: id_data }),
          certificates: setOf(pems),
          signerInfos: new SignerInfos(),
        }),
      ).buffer,
    }),
  );

export type SignedMessage = {
  /** Empty when only the attributes say something. */
  content: Uint8Array;
  /** Who signed it. Whether that means anything is for the caller to decide. */
  signer: string;
  attributes: Map<string, ArrayBuffer>;
};
const same = (a: ArrayBuffer, b: ArrayBuffer) => Buffer.from(a).equals(Buffer.from(b));

/** Reads a message with one signature, and gives it back only when the signature is right. */
export const readSigned = (bytes: Uint8Array): SignedMessage =>
  readingFrom(() => signedIn(bytes), "This is not a signed message: it is not written the way it has to be.");
function signedIn(bytes: Uint8Array): SignedMessage {
  const no = (what: string) => new BadRequest(`This is not a signed message: ${what}.`);
  const { contentType, content: whole } = AsnConvert.parse(bytes, ContentInfo);
  if (contentType !== id_signedData) throw no("it is of another kind");
  const data = AsnConvert.parse(whole, SignedData);
  const { encapContentInfo: inner, certificates, signerInfos } = data;
  const [info] = signerInfos;
  if (!info || signerInfos.length > 1) throw no("it needs exactly one signature");
  const { issuerAndSerialNumber: by, subjectKeyIdentifier: keyId } = info.sid;
  const signer = [...(certificates ?? [])]
    .flatMap(({ certificate }) => certificate ?? [])
    .find(({ tbsCertificate: one }) =>
      by
        ? same(one.serialNumber, by.serialNumber) && same(der(one.issuer).buffer, der(by.issuer).buffer)
        : keyId && one.extensions?.some(({ extnValue }) => same(extnValue.buffer, der(keyId).buffer)),
    );
  if (!signer) throw no("the certificate of its signer is missing");
  const hash = hashes[info.digestAlgorithm.algorithm];
  if (!hash) throw no("sign it with SHA-256, SHA-384 or SHA-512");
  if (!info.signedAttrs?.length) throw no("it has no signed attributes");

  const attributes = new Map(info.signedAttrs.map(({ attrType, attrValues }) => [attrType, attrValues[0]!]));
  if (attributes.size !== info.signedAttrs.length) throw no("an attribute is there twice");
  const content = inner.eContent?.single ? new Uint8Array(inner.eContent.single.buffer) : new Uint8Array();
  const digest = attributes.get(ids.digest);
  const real = createHash(hash).update(content).digest();
  if (!digest || !Buffer.from(AsnConvert.parse(digest, OctetString).buffer).equals(real))
    throw no("its content was changed");
  // They are signed as a set, and sent with another first byte.
  const signed = written(0x31, ...info.signedAttrs.map(der));
  const pem = pemOf("CERTIFICATE", der(signer));
  const key = createPublicKey(pem);
  const { algorithm } = info.signatureAlgorithm;
  const name = together[algorithm]?.[hash] ?? algorithm;
  if (!signedBy(key, name, signed, info.signature.buffer)) throw no("its signature is wrong");
  return { content, signer: pem, attributes };
}

/** Signs content together with facts about it. */
export function writeSigned(
  content: Uint8Array | undefined,
  facts: [type: string, value: ArrayBuffer][],
  own: { certificate: string; key: string },
) {
  const signer = new Signer(own.key);
  const digest = createHash("sha256")
    .update(content ?? "")
    .digest();
  const all: [string, ArrayBuffer][] = [
    [ids.contentType, dataType.buffer],
    [ids.digest, der(octets(digest)).buffer],
    ...facts,
  ];
  // DER wants the parts of a set in the order of their bytes.
  const attributes = all
    .map(([attrType, value]) => new Attribute({ attrType, attrValues: [value] }))
    .sort((a, b) => Buffer.compare(der(a), der(b)));
  const signature = signer.sign(written(0x31, ...attributes.map(der)));
  return der(
    new ContentInfo({
      contentType: id_signedData,
      content: der(
        new SignedData({
          version: 1,
          digestAlgorithms: new DigestAlgorithmIdentifiers([sha256()]),
          encapContentInfo: new EncapsulatedContentInfo({
            eContentType: id_data,
            ...(content && { eContent: new EncapsulatedContent({ single: octets(content) }) }),
          }),
          certificates: setOf([own.certificate]),
          signerInfos: new SignerInfos([
            new SignerInfo({
              version: 1,
              sid: new SignerIdentifier({ issuerAndSerialNumber: named(own.certificate) }),
              digestAlgorithm: sha256(),
              signedAttrs: attributes,
              signatureAlgorithm: signer.algorithm,
              signature: octets(signature),
            }),
          ]),
        }),
      ).buffer,
    }),
  );
}

/** Locks something so that only the owner of an RSA key can read it. */
export function writeEnvelope(bytes: Uint8Array, recipient: string, cipher: EnvelopeCipher = "aes-256-cbc") {
  const key = createPublicKey(recipient);
  if (key.asymmetricKeyType !== "rsa") throw new BadRequest("Only an RSA key can open an envelope.");
  const locked = lockFor(key, bytes, cipher);
  return der(
    new ContentInfo({
      contentType: id_envelopedData,
      content: der(
        new EnvelopedData({
          version: 0,
          recipientInfos: new RecipientInfos([
            new RecipientInfo({
              ktri: new KeyTransRecipientInfo({
                version: 0,
                rid: new RecipientIdentifier({ issuerAndSerialNumber: named(recipient) }),
                keyEncryptionAlgorithm: new AlgorithmIdentifier({ algorithm: ids.rsa, parameters: nothing }),
                encryptedKey: octets(locked.key),
              }),
            }),
          ]),
          encryptedContentInfo: new EncryptedContentInfo({
            contentType: id_data,
            contentEncryptionAlgorithm: new AlgorithmIdentifier({
              algorithm: cipherIds[cipher],
              parameters: der(octets(locked.iv)).buffer,
            }),
            encryptedContent: new EncryptedContent({ value: octets(locked.content) }),
          }),
        }),
      ).buffer,
    }),
  );
}

/** Opens what was locked for us. The same words for everything that is wrong with it. */
export function readEnvelope(bytes: Uint8Array, own: { certificate: string; key: string }) {
  const no = new BadRequest("This envelope is not for us, or it is broken.");
  let data: EnvelopedData;
  let iv: Uint8Array;
  try {
    const { contentType, content } = AsnConvert.parse(bytes, ContentInfo);
    if (contentType !== id_envelopedData) throw no;
    data = AsnConvert.parse(content, EnvelopedData);
    iv = new Uint8Array(
      AsnConvert.parse(data.encryptedContentInfo.contentEncryptionAlgorithm.parameters!, OctetString).buffer,
    );
  } catch {
    throw no;
  }
  const { contentEncryptionAlgorithm, encryptedContent } = data.encryptedContentInfo;
  const cipher = ciphers[contentEncryptionAlgorithm.algorithm];
  if (!cipher) throw new BadRequest("Lock the envelope with AES-128 or AES-256 in CBC mode.");
  const mine = named(own.certificate);
  const ours = data.recipientInfos.find(({ ktri }) => {
    const by = ktri?.rid.issuerAndSerialNumber;
    return by && same(by.serialNumber, mine.serialNumber) && same(der(by.issuer).buffer, der(mine.issuer).buffer);
  })?.ktri;
  const { value, constructedValue = [] } = encryptedContent ?? {};
  const content = value
    ? new Uint8Array(value.buffer)
    : Buffer.concat(constructedValue.map((part) => new Uint8Array(part.buffer)));
  if (!ours || ours.keyEncryptionAlgorithm.algorithm !== ids.rsa || iv.length !== 16) throw no;
  const opened = unlock(own.key, { cipher, iv, key: new Uint8Array(ours.encryptedKey.buffer), content });
  if (!opened) throw no;
  return { content: opened, cipher };
}
