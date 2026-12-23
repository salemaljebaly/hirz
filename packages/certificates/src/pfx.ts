import { createHash, createPrivateKey } from "node:crypto";
import { checksumWithPassword, lockWithPassword } from "@hirz/crypto";
import { ContentInfo, id_data } from "@peculiar/asn1-cms";
import {
  AuthenticatedSafe,
  CertBag,
  id_certBag,
  id_pkcs8ShroudedKeyBag,
  id_x509Certificate,
  MacData,
  PFX,
  PKCS8ShroudedKeyBag,
  PKCS12Attribute,
  SafeBag,
  SafeContents,
} from "@peculiar/asn1-pfx";
import { DigestInfo } from "@peculiar/asn1-rsa";
import { OctetString } from "@peculiar/asn1-schema";
import { AlgorithmIdentifier } from "@peculiar/asn1-x509";
import { bytesOf, der } from "./encode";
import { certificatesIn } from "./read";

const ids = {
  pbes2: "1.2.840.113549.1.5.13",
  pbkdf2: "1.2.840.113549.1.5.12",
  hmacSha256: "1.2.840.113549.2.9",
  aes256: "2.16.840.1.101.3.4.1.42",
  sha256: "2.16.840.1.101.3.4.2.1",
  localKey: "1.2.840.113549.1.9.21",
};
const nothing = new Uint8Array([5, 0]).buffer;

/** One after the other, the way ASN.1 has them. Nobody has written these two small parts of PKCS #5 for us. */
const written = (tag: number, ...parts: Uint8Array[]) => {
  const inner = Buffer.concat(parts);
  const { length } = inner;
  const size = length < 128 ? [length] : length < 256 ? [0x81, length] : [0x82, length >> 8, length & 255];
  return new Uint8Array(Buffer.concat([Buffer.from([tag, ...size]), inner]));
};
const sequence = (...parts: Uint8Array[]) => written(0x30, ...parts);
const integer = (value: number) => {
  const hex = value.toString(16);
  const bytes = Buffer.from(hex.padStart(hex.length + (hex.length % 2), "0"), "hex");
  // A first bit of one would make it negative.
  return written(2, Buffer.from(bytes[0]! & 0x80 ? [0] : []), bytes);
};
const algorithm = (id: string, parameters: Uint8Array<ArrayBuffer>) =>
  new AlgorithmIdentifier({ algorithm: id, parameters: parameters.buffer });
const octets = (bytes: Uint8Array) => new OctetString(new Uint8Array(bytes));

async function lockedKey(key: string, password: string) {
  const plain = createPrivateKey(key).export({ type: "pkcs8", format: "der" });
  const { salt, iv, rounds, locked } = await lockWithPassword(password, plain);
  const hash = der(new AlgorithmIdentifier({ algorithm: ids.hmacSha256, parameters: nothing }));
  const derive = algorithm(ids.pbkdf2, sequence(der(octets(salt)), integer(rounds), hash));
  const scheme = sequence(der(derive), der(algorithm(ids.aes256, der(octets(iv)))));
  return new PKCS8ShroudedKeyBag({
    encryptionAlgorithm: algorithm(ids.pbes2, scheme),
    encryptedData: octets(locked),
  });
}

/**
 * A certificate, its private key and everybody above it in one file (PKCS #12),
 * the way Windows and Java want them. The key is locked with AES-256.
 */
export async function pfxOf(
  { certificate, chain, key }: Record<"certificate" | "chain" | "key", string>,
  password: string,
) {
  // So a program knows which of the certificates the key belongs to.
  // Assigned afterwards, because the constructor of this one forgets what it is given.
  const own = Object.assign(new PKCS12Attribute(), {
    attrId: ids.localKey,
    attrValues: [der(octets(createHash("sha1").update(bytesOf(certificate)).digest())).buffer],
  });
  const certificates = [certificate, ...certificatesIn(chain).map(({ pem }) => pem)].map(
    (pem, at) =>
      new SafeBag({
        bagId: id_certBag,
        bagValue: der(new CertBag({ certId: id_x509Certificate, certValue: der(octets(bytesOf(pem))).buffer })).buffer,
        ...(at === 0 && { bagAttributes: [own] }),
      }),
  );
  const locked = new SafeBag({
    bagId: id_pkcs8ShroudedKeyBag,
    bagValue: der(await lockedKey(key, password)).buffer,
    bagAttributes: [own],
  });
  const plain = (content: object) =>
    new ContentInfo({ contentType: id_data, content: der(octets(der(content))).buffer });
  const safe = der(new AuthenticatedSafe([plain(new SafeContents(certificates)), plain(new SafeContents([locked]))]));
  const { salt, rounds, sum } = checksumWithPassword(password, safe);
  return der(
    new PFX({
      version: 3,
      authSafe: new ContentInfo({ contentType: id_data, content: der(octets(safe)).buffer }),
      macData: new MacData({
        mac: new DigestInfo({
          digestAlgorithm: new AlgorithmIdentifier({ algorithm: ids.sha256, parameters: nothing }),
          digest: octets(sum),
        }),
        macSalt: octets(salt),
        iterations: rounds,
      }),
    }),
  );
}
