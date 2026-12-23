import { createPrivateKey, createPublicKey, generateKeyPair, type KeyObject, sign } from "node:crypto";
import { promisify } from "node:util";
import { AlgorithmIdentifier } from "@peculiar/asn1-x509";

const rsa = { hash: "sha256" as string | null, signature: "1.2.840.113549.1.1.11" };
/** The keys that a certificate can have, and how an authority with such a key signs. */
const kinds = {
  "ecdsa-p256": { title: "ECDSA P-256", hash: "sha256", signature: "1.2.840.10045.4.3.2" },
  "ecdsa-p384": { title: "ECDSA P-384", hash: "sha384", signature: "1.2.840.10045.4.3.3" },
  "rsa-2048": { title: "RSA 2048", ...rsa },
  "rsa-3072": { title: "RSA 3072", ...rsa },
  "rsa-4096": { title: "RSA 4096", ...rsa },
  ed25519: { title: "Ed25519", hash: null, signature: "1.3.101.112" },
};
export type Kind = keyof typeof kinds;
export const factsOf = (kind: Kind) => kinds[kind];

/** Which of our kinds a key is, or nothing when it is none of them. */
export function kindOf(key: KeyObject): Kind | undefined {
  const { asymmetricKeyType: type, asymmetricKeyDetails: details = {} } = key;
  const name =
    type === "ec"
      ? { prime256v1: "ecdsa-p256", secp384r1: "ecdsa-p384" }[details.namedCurve ?? ""]
      : type === "rsa"
        ? `rsa-${details.modulusLength}`
        : type;
  return name && Object.hasOwn(kinds, name) ? (name as Kind) : undefined;
}
export type Pair = { key: string; publicKey: KeyObject };
const generate = promisify(generateKeyPair);
export async function newPair(kind: Kind): Promise<Pair> {
  const { privateKey, publicKey } =
    kind === "ed25519"
      ? await generate("ed25519")
      : kind === "ecdsa-p256" || kind === "ecdsa-p384"
        ? await generate("ec", { namedCurve: kind === "ecdsa-p256" ? "prime256v1" : "secp384r1" })
        : await generate("rsa", { modulusLength: Number(kind.slice(4)) });
  return { key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), publicKey };
}

/** A private key that signs whatever is written in ASN.1. */
export class Signer {
  readonly publicKey: KeyObject;
  readonly kind: Kind;
  readonly #key: KeyObject;
  constructor(readonly pem: string) {
    this.#key = createPrivateKey(pem);
    this.publicKey = createPublicKey(this.#key);
    const kind = kindOf(this.publicKey);
    if (!kind) throw new Error("An authority cannot have a key of this kind.");
    this.kind = kind;
  }
  get algorithm() {
    const { signature, hash } = kinds[this.kind];
    // RSA writes an empty parameter, the others write none.
    return new AlgorithmIdentifier({
      algorithm: signature,
      ...(this.kind.startsWith("rsa") && hash ? { parameters: new Uint8Array([5, 0]).buffer } : {}),
    });
  }
  sign(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
    return new Uint8Array(sign(kinds[this.kind].hash, bytes, this.#key));
  }
}
