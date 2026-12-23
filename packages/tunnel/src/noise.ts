import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
} from "node:crypto";

/**
 * Noise_KK_25519_AESGCM_SHA256, revision 34 of the Noise Protocol
 * Framework. Both sides know the key of the other before they begin, so
 * whoever carries the messages can neither read them nor pretend to be one of
 * the two. Keys of a connection are made for it alone and forgotten with it.
 */
export type KeyPair = { publicKey: Buffer; privateKey: Buffer };

const inDer = {
  private: Buffer.from("302e020100300506032b656e04220420", "hex"),
  public: Buffer.from("302a300506032b656e032100", "hex"),
};
export function newKeyPair(): KeyPair {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  return {
    publicKey: publicKey.export({ type: "spki", format: "der" }).subarray(-32),
    privateKey: privateKey.export({ type: "pkcs8", format: "der" }).subarray(-32),
  };
}
const privateKeyOf = (raw: Buffer) =>
  createPrivateKey({ key: Buffer.concat([inDer.private, raw]), format: "der", type: "pkcs8" });
export function keyPairOf(privateKey: Buffer): KeyPair {
  const publicKey = createPublicKey(privateKeyOf(privateKey)).export({ type: "spki", format: "der" }).subarray(-32);
  return { publicKey, privateKey };
}
function shared({ privateKey }: KeyPair, other: Buffer): Buffer {
  if (other.length !== 32) throw new NoiseError();
  const publicKey = createPublicKey({ key: Buffer.concat([inDer.public, other]), format: "der", type: "spki" });
  const secret = diffieHellman({ privateKey: privateKeyOf(privateKey), publicKey });
  // What a key without any strength of its own would give.
  if (secret.every((byte) => byte === 0)) throw new NoiseError();
  return secret;
}

export class NoiseError extends Error {
  override name = "NoiseError";
  constructor() {
    super("A message is not from the other side.");
  }
}
export const overhead = 16;
/** One direction. Every message has its place in the order, so none can be left out, doubled or moved. */
class Cipher {
  #count = 0n;
  constructor(readonly key: Buffer) {}
  #nonce() {
    const nonce = Buffer.alloc(12);
    nonce.writeBigUInt64BE(this.#count++, 4);
    return nonce;
  }
  seal(text: Uint8Array, more: Buffer = Buffer.alloc(0)): Buffer {
    const cipher = createCipheriv("aes-256-gcm", this.key, this.#nonce(), { authTagLength: overhead });
    cipher.setAAD(more);
    return Buffer.concat([cipher.update(text), cipher.final(), cipher.getAuthTag()]);
  }
  open(sealed: Buffer, more: Buffer = Buffer.alloc(0)): Buffer {
    if (sealed.length < overhead) throw new NoiseError();
    const at = sealed.length - overhead;
    const cipher = createDecipheriv("aes-256-gcm", this.key, this.#nonce(), { authTagLength: overhead });
    cipher.setAAD(more);
    cipher.setAuthTag(sealed.subarray(at));
    try {
      return Buffer.concat([cipher.update(sealed.subarray(0, at)), cipher.final()]);
    } catch {
      throw new NoiseError();
    }
  }
}
const sha256 = (...parts: Buffer[]) => {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part);
  return hash.digest();
};

export type Transport = { seal(text: Uint8Array): Buffer; open(sealed: Buffer): Buffer };
/** The two messages at the start. The first is from the side that asks. */
export class Handshake {
  /** The name of what is spoken, filled up to 32 bytes. */
  #hash = Buffer.concat([Buffer.from("Noise_KK_25519_AESGCM_SHA256")], 32);
  #chain = this.#hash;
  #cipher: Cipher | undefined;
  readonly #own: KeyPair;
  #theirs: Buffer | undefined;
  constructor(
    readonly asks: boolean,
    readonly me: KeyPair,
    readonly other: Buffer,
    options: { prologue?: Buffer; ephemeral?: KeyPair } = {},
  ) {
    this.#own = options.ephemeral ?? newKeyPair();
    this.#mix(options.prologue ?? Buffer.alloc(0));
    for (const key of asks ? [me.publicKey, other] : [other, me.publicKey]) this.#mix(key);
  }
  #mix(data: Buffer) {
    this.#hash = sha256(this.#hash, data);
  }
  #learn(secret: Buffer) {
    const out = Buffer.from(hkdfSync("sha256", secret, this.#chain, "", 64));
    this.#chain = out.subarray(0, 32);
    this.#cipher = new Cipher(out.subarray(32));
  }
  /** The two halves that the first message proves, or the two that the second does. */
  #keys(first: boolean) {
    const { asks, me, other } = this;
    const own = this.#own;
    if (first) {
      this.#learn(asks ? shared(own, other) : shared(me, this.#theirs!));
      this.#learn(shared(me, other));
    } else {
      this.#learn(shared(own, this.#theirs!));
      this.#learn(asks ? shared(me, this.#theirs!) : shared(own, other));
    }
  }
  write(text: Uint8Array = Buffer.alloc(0)): Buffer {
    this.#mix(this.#own.publicKey);
    this.#keys(this.asks);
    const sealed = this.#cipher!.seal(text, this.#hash);
    this.#mix(sealed);
    return Buffer.concat([this.#own.publicKey, sealed]);
  }
  read(message: Buffer): Buffer {
    this.#theirs = Buffer.from(message.subarray(0, 32));
    const sealed = message.subarray(32);
    this.#mix(this.#theirs);
    this.#keys(!this.asks);
    const text = this.#cipher!.open(sealed, this.#hash);
    this.#mix(sealed);
    return text;
  }
  /** After both messages: one key for each direction. */
  finish(): Transport {
    const out = Buffer.from(hkdfSync("sha256", Buffer.alloc(0), this.#chain, "", 64));
    const [first, second] = [new Cipher(out.subarray(0, 32)), new Cipher(out.subarray(32))];
    const [mine, theirs] = this.asks ? [first, second] : [second, first];
    return { seal: (text) => mine.seal(text), open: (sealed) => theirs.open(sealed) };
  }
}
