import "reflect-metadata";
import { randomBytes, X509Certificate } from "node:crypto";
import { isIP } from "node:net";
import * as x509 from "@peculiar/x509";

const DAY = 86_400_000;
const algorithms = {
  ec: { key: { name: "ECDSA", namedCurve: "P-256" }, signing: { name: "ECDSA", hash: "SHA-256" } },
  /** For those who were built before curves were common. */
  rsa: {
    key: {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 3072,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    signing: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
  },
} as const;
export type KeyType = keyof typeof algorithms;
export const newPair = (type: KeyType) =>
  crypto.subtle.generateKey(algorithms[type].key, true, ["sign", "verify"]) as Promise<CryptoKeyPair>;

/** Never negative and never the same twice. */
const serial = () => `00${randomBytes(15).toString("hex")}`;
export const keyPem = async (key: CryptoKey) => {
  const text = Buffer.from(await crypto.subtle.exportKey("pkcs8", key)).toString("base64");
  return `-----BEGIN ${"PRIVATE KEY"}-----\n${text.match(/.{1,64}/g)!.join("\n")}\n-----END ${"PRIVATE KEY"}-----\n`;
};
const certificatePem = (certificate: x509.X509Certificate) => `${certificate.toString("pem")}\n`;
/** The way programs print it: `AB:CD:…`. */
export const fingerprintOf = (certificate: string | Buffer) => new X509Certificate(certificate).fingerprint256;

export class BadRequest extends Error {
  override name = "BadRequest";
}
const typeOf = (name: string): "ip" | "url" | "dns" => (isIP(name) ? "ip" : name.includes(":") ? "url" : "dns");
type Subject = {
  name: string;
  days: number;
  for: "server" | "client";
  /** Names, addresses and URIs. Each is written as what it is. */
  names?: string[];
  key: CryptoKey;
};

/** An authority: its certificate, and the key that signs others with it. */
export class Authority {
  private constructor(
    readonly certificate: string,
    readonly key: string,
    readonly type: KeyType,
    private readonly issuer: x509.X509Certificate,
    private readonly signer: CryptoKey,
  ) {}
  get fingerprint() {
    return fingerprintOf(this.certificate);
  }

  static async make(name: string, type: KeyType = "ec", days = 3650): Promise<Authority> {
    const keys = await newPair(type);
    const certificate = await x509.X509CertificateGenerator.createSelfSigned({
      serialNumber: serial(),
      name: [{ CN: [name] }],
      notBefore: new Date(Date.now() - DAY),
      notAfter: new Date(Date.now() + days * DAY),
      signingAlgorithm: algorithms[type].signing,
      keys,
      extensions: [
        new x509.BasicConstraintsExtension(true, 0, true),
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign, true),
        await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
      ],
    });
    return new Authority(
      certificatePem(certificate),
      await keyPem(keys.privateKey),
      type,
      certificate,
      keys.privateKey,
    );
  }
  static async read({ certificate, key }: { certificate: string; key: string }): Promise<Authority> {
    const issuer = new x509.X509Certificate(certificate);
    const type = issuer.publicKey.algorithm.name === "ECDSA" ? "ec" : "rsa";
    const der = Buffer.from(key.replace(/-----[^-]+-----|\s/g, ""), "base64");
    const signer = await crypto.subtle.importKey("pkcs8", der, algorithms[type].key, true, ["sign"]);
    return new Authority(certificate, key, type, issuer, signer);
  }

  /** Signs for a public key. A certificate never outlives its authority. */
  async sign({ name, days, names = [], key, for: use }: Subject): Promise<string> {
    const until = Math.min(Date.now() + days * DAY, this.issuer.notAfter.getTime());
    const { serverAuth, clientAuth } = x509.ExtendedKeyUsage;
    const usages = x509.KeyUsageFlags.digitalSignature | x509.KeyUsageFlags.keyEncipherment;
    const certificate = await x509.X509CertificateGenerator.create({
      serialNumber: serial(),
      subject: [{ CN: [name] }],
      issuer: this.issuer.subject,
      notBefore: new Date(Date.now() - DAY),
      notAfter: new Date(until),
      signingAlgorithm: algorithms[this.type].signing,
      publicKey: key,
      signingKey: this.signer,
      extensions: [
        new x509.BasicConstraintsExtension(false),
        new x509.KeyUsagesExtension(
          key.algorithm.name === "ECDSA" ? x509.KeyUsageFlags.digitalSignature : usages,
          true,
        ),
        new x509.ExtendedKeyUsageExtension([use === "server" ? serverAuth : clientAuth]),
        ...(names.length
          ? [new x509.SubjectAlternativeNameExtension(names.map((value) => ({ type: typeOf(value), value })))]
          : []),
        await x509.SubjectKeyIdentifierExtension.create(key),
        await x509.AuthorityKeyIdentifierExtension.create(this.issuer.publicKey),
      ],
    });
    return certificatePem(certificate);
  }
}

/** The public key of a request for a certificate, once it is proven that whoever asks has the private one. */
export async function requestedKey(request: string): Promise<CryptoKey> {
  let read: x509.Pkcs10CertificateRequest;
  try {
    read = new x509.Pkcs10CertificateRequest(request);
  } catch {
    throw new BadRequest("This is not a request for a certificate in PEM.");
  }
  const { name, modulusLength } = read.publicKey.algorithm as Partial<RsaHashedKeyAlgorithm>;
  const strong = name === "ECDSA" || (name === "RSASSA-PKCS1-v1_5" && (modulusLength ?? 0) >= 2048);
  if (!strong) throw new BadRequest("Its key has to be RSA with 2048 bits or more, or a curve of NIST.");
  if (!(await read.verify().catch(() => false)))
    throw new BadRequest("The signature of this request is wrong, so nobody knows whose key it is.");
  return read.publicKey.export();
}
