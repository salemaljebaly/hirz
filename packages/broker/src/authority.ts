import { createSecureContext, type SecureContext } from "node:tls";
import { Authority as Issuer, keyPem, newPair } from "@hirz/certificates";

const DAY = 86_400_000;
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
    private readonly issuer: Issuer,
    private readonly own: CryptoKeyPair,
    private readonly ownPem: string,
  ) {}
  get certificate() {
    return this.issuer.certificate;
  }
  get key() {
    return this.issuer.key;
  }
  get fingerprint() {
    return this.issuer.fingerprint;
  }

  static async make(name = "Hirz agent proxy"): Promise<Authority> {
    return Authority.#with(await Issuer.make(name));
  }
  static async read(kept: Kept): Promise<Authority> {
    return Authority.#with(await Issuer.read(kept));
  }
  static async #with(issuer: Issuer) {
    const own = await newPair("ec");
    return new Authority(issuer, own, await keyPem(own.privateKey));
  }

  for(host: string): Promise<SecureContext> {
    const known = this.#hosts.get(host);
    if (known && known.until > Date.now()) return known.context;
    if (this.#hosts.size > 2000) this.#hosts.clear();
    const context = this.#sign(host);
    this.#hosts.set(host, { context, until: Date.now() + DAY });
    context.catch(() => this.#hosts.delete(host));
    return context;
  }
  async #sign(host: string) {
    const certificate = await this.issuer.sign({
      name: "On the way through a proxy for agents",
      ...{ days: 7, for: "server", names: [host], key: this.own.publicKey },
    });
    return createSecureContext({ key: this.ownPem, cert: `${certificate}${this.certificate}` });
  }
}
