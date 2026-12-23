import "reflect-metadata";
import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { createSecureContext, type SecureContext } from "node:tls";
import * as x509 from "@peculiar/x509";

const kind = { name: "ECDSA", namedCurve: "P-256" };
const signing = { name: "ECDSA", hash: "SHA-256" };
const day = 86_400_000;
const serial = () => `00${randomBytes(15).toString("hex")}`;
const pemOf = async (key: CryptoKey) => {
  const text = Buffer.from(await crypto.subtle.exportKey("pkcs8", key)).toString("base64");
  return `-----BEGIN ${"PRIVATE KEY"}-----\n${text.match(/.{1,64}/g)!.join("\n")}\n-----END ${"PRIVATE KEY"}-----\n`;
};
/** What a proxy keeps between two starts, so agents need not learn to trust it again. */
export type Kept = { certificate: string; key: string };

/**
 * The authority of one proxy. Agents trust it, so the proxy can read what
 * they send and put the credential in. It signs for a host at the moment an
 * agent goes there.
 */
export class Authority {
  readonly #hosts = new Map<string, { context: Promise<SecureContext>; until: number }>();
  private constructor(
    readonly certificate: string,
    readonly fingerprint: string,
    readonly key: string,
    private readonly issuer: x509.X509Certificate,
    private readonly signer: CryptoKey,
    private readonly own: CryptoKeyPair,
    private readonly ownPem: string,
  ) {}

  static async make(name = "Hirz agent proxy"): Promise<Authority> {
    const keys = (await crypto.subtle.generateKey(kind, true, ["sign", "verify"])) as CryptoKeyPair;
    const certificate = await x509.X509CertificateGenerator.createSelfSigned({
      serialNumber: serial(),
      name: `CN=${name}`,
      notBefore: new Date(Date.now() - day),
      notAfter: new Date(Date.now() + 3650 * day),
      signingAlgorithm: signing,
      keys,
      extensions: [
        new x509.BasicConstraintsExtension(true, 0, true),
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign, true),
        await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
      ],
    });
    return Authority.read({ certificate: `${certificate.toString("pem")}\n`, key: await pemOf(keys.privateKey) });
  }
  static async read({ certificate, key }: Kept): Promise<Authority> {
    const issuer = new x509.X509Certificate(certificate);
    const signer = await crypto.subtle.importKey(
      "pkcs8",
      Buffer.from(key.replace(/-----[^-]+-----|\s/g, ""), "base64"),
      kind,
      true,
      ["sign"],
    );
    const own = (await crypto.subtle.generateKey(kind, true, ["sign", "verify"])) as CryptoKeyPair;
    const print = Buffer.from(await issuer.getThumbprint("SHA-256"))
      .toString("hex")
      .toUpperCase();
    const fingerprint = print.match(/../g)!.join(":");
    return new Authority(certificate, fingerprint, key, issuer, signer, own, await pemOf(own.privateKey));
  }

  for(host: string): Promise<SecureContext> {
    const known = this.#hosts.get(host);
    if (known && known.until > Date.now()) return known.context;
    if (this.#hosts.size > 2000) this.#hosts.clear();
    const context = this.#sign(host);
    this.#hosts.set(host, { context, until: Date.now() + day });
    context.catch(() => this.#hosts.delete(host));
    return context;
  }
  async #sign(host: string) {
    const certificate = await x509.X509CertificateGenerator.create({
      serialNumber: serial(),
      subject: "CN=On the way through a proxy for agents",
      issuer: this.issuer.subject,
      notBefore: new Date(Date.now() - day),
      notAfter: new Date(Date.now() + 7 * day),
      signingAlgorithm: signing,
      publicKey: this.own.publicKey,
      signingKey: this.signer,
      extensions: [
        new x509.BasicConstraintsExtension(false),
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
        new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
        new x509.SubjectAlternativeNameExtension([{ type: isIP(host) ? "ip" : "dns", value: host }]),
        await x509.AuthorityKeyIdentifierExtension.create(this.issuer.publicKey),
      ],
    });
    return createSecureContext({ key: this.ownPem, cert: `${certificate.toString("pem")}\n${this.certificate}` });
  }
}
