import { z } from "zod";
import { ApprovalStep } from "./approvals";
import { del, done, flag, get, id, main, patch, post, secret, slug, when } from "./route";

export type KeyUse = "encrypt" | "sign" | "mac" | "agree";
export type KeyFacts = {
  title: string;
  use: KeyUse;
  /** Which hash a signature is made with. The first one is taken when none is named. */
  hashes?: readonly KeyHash[];
  /** It can sign a hash that somebody made already, so a big file does not have to travel. */
  digest?: boolean;
  /** Whether others can encrypt or check without asking us. */
  public?: boolean;
  /** The longest text in bytes. It is the size of a key, not of a document. */
  most?: number;
};
export const keyHashes = ["sha256", "sha384", "sha512"] as const;
export type KeyHash = (typeof keyHashes)[number];
const rsa = { public: true, use: "sign", hashes: keyHashes } as const;
const curve = { public: true, use: "sign", digest: true } as const;

/** Every algorithm that a key can have. The first of each use is the one to take when nothing speaks against it. */
export const keyKinds = {
  "aes-256-gcm": { title: "AES-256-GCM", use: "encrypt" },
  "aes-128-gcm": { title: "AES-128-GCM", use: "encrypt" },
  "chacha20-poly1305": { title: "ChaCha20-Poly1305", use: "encrypt" },
  "rsa-oaep-2048": { title: "RSA-OAEP 2048", use: "encrypt", public: true, most: 190 },
  "rsa-oaep-3072": { title: "RSA-OAEP 3072", use: "encrypt", public: true, most: 318 },
  "rsa-oaep-4096": { title: "RSA-OAEP 4096", use: "encrypt", public: true, most: 446 },
  ed25519: { title: "Ed25519", use: "sign", public: true },
  "ecdsa-p256": { title: "ECDSA P-256", ...curve, hashes: ["sha256"] },
  "ecdsa-p384": { title: "ECDSA P-384", ...curve, hashes: ["sha384"] },
  "ecdsa-p521": { title: "ECDSA P-521", ...curve, hashes: ["sha512"] },
  "ecdsa-secp256k1": { title: "ECDSA secp256k1", ...curve, hashes: ["sha256"] },
  "rsa-pss-2048": { title: "RSA-PSS 2048", ...rsa },
  "rsa-pss-3072": { title: "RSA-PSS 3072", ...rsa },
  "rsa-pss-4096": { title: "RSA-PSS 4096", ...rsa },
  "rsa-pkcs1-2048": { title: "RSA PKCS #1 2048", ...rsa, digest: true },
  "rsa-pkcs1-3072": { title: "RSA PKCS #1 3072", ...rsa, digest: true },
  "rsa-pkcs1-4096": { title: "RSA PKCS #1 4096", ...rsa, digest: true },
  "ml-dsa-44": { title: "ML-DSA-44", use: "sign", public: true },
  "ml-dsa-65": { title: "ML-DSA-65", use: "sign", public: true },
  "ml-dsa-87": { title: "ML-DSA-87", use: "sign", public: true },
  "hmac-sha256": { title: "HMAC-SHA-256", use: "mac" },
  "hmac-sha384": { title: "HMAC-SHA-384", use: "mac" },
  "hmac-sha512": { title: "HMAC-SHA-512", use: "mac" },
  "ml-kem-768": { title: "ML-KEM-768", use: "agree", public: true },
  "ml-kem-1024": { title: "ML-KEM-1024", use: "agree", public: true },
} as const satisfies Record<string, KeyFacts>;
export type KeyKind = keyof typeof keyKinds;
export const keyKindNames = Object.keys(keyKinds) as [KeyKind, ...KeyKind[]];
export const keyFacts = (kind: KeyKind): KeyFacts => keyKinds[kind];

/** What reads the signature decides which keys it can be. ML-DSA is too new for all of them. */
const signingKinds = {
  /** Certificates that programs for signing read. */
  certificate: /^(ecdsa-p256|ecdsa-p384|ed25519|rsa-pkcs1-\d+)$/,
  jar: /^(ecdsa-p256|ecdsa-p384|rsa-pkcs1-\d+)$/,
  exe: /^(ecdsa-p256|ecdsa-p384|rsa-pkcs1-\d+)$/,
  /** cosign takes SHA-256 only when a key has a name like ours, hashes before it signs, and expects PKCS #1 of RSA. */
  image: /^(ecdsa-p256|rsa-pkcs1-\d+)$/,
  gpg: /^(ecdsa-p(256|384|521)|ed25519|rsa-pkcs1-\d+)$/,
  pkcs11: /^(ecdsa-p(256|384|521)|ed25519|rsa-(pkcs1|pss)-\d+)$/,
};
export type SigningUse = keyof typeof signingKinds;
export const canSign = (use: SigningUse, kind: KeyKind) => signingKinds[use].test(kind);

/** A megabyte. Whatever is bigger is encrypted with a data key, or signed by its hash. */
export const longestText = 1024 * 1024;
const tooLong = (most: number) => `It may be ${most === longestText ? "one megabyte" : `${most} bytes`} at most.`;
const bytesIn = (text: string) => (text.length / 4) * 3 - (text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0);
const base64 = (most = longestText) =>
  z
    .base64("Send it as base64.")
    .max(Math.ceil(most / 3) * 4, tooLong(most))
    .refine((text) => bytesIn(text) <= most, tooLong(most));
const context = z
  .string()
  .max(4096)
  .default("")
  .describe(
    "What it belongs to, such as an order number. It is not secret, and opening it needs the same words again.",
  );
const sealed = z
  .string()
  .max(2 * longestText)
  .regex(/^hirz:\d{1,9}:[A-Za-z0-9+/]+={0,2}$/, "This is not something that a key of ours has encrypted.")
  .describe("What `encrypt` answered. It says itself which version of the key it needs.");
const signature = z
  .enum(["der", "raw"])
  .default("der")
  .describe("How a signature of a curve is written: `der` for certificates and OpenSSL, `raw` for JWTs and browsers.");
/** The message itself, or its hash. */
const signed = {
  message: base64().optional(),
  digest: base64(64).optional().describe("The hash of the message, when the message is too big to send."),
  hash: z.enum(keyHashes).optional().describe("Only RSA lets you choose. SHA-256 is taken when you do not."),
  format: signature,
};
const oneOf = <T extends { message?: string | undefined; digest?: string | undefined }>(body: T) =>
  (body.message === undefined) !== (body.digest === undefined);
const wantsOne = { path: ["message"], message: "Send either `message` or `digest`." };

const versionNumber = z.number().int().min(1);
export const KeyVersion = z.object({
  version: versionNumber,
  state: z.enum(["on", "off"]).describe("`off` opens and signs nothing until it is turned on again."),
  origin: z.enum(["made", "imported"]),
  uses: z.number().describe("Counted every few seconds, so the newest ones may be missing."),
  lastUsedAt: when.nullable(),
  createdAt: when,
});
export const Key = z.object({
  id,
  name: slug,
  description: z.string(),
  kind: z.enum(keyKindNames),
  use: z.enum(["encrypt", "sign", "mac", "agree"]),
  state: z.enum(["on", "off", "removing"]),
  removeAt: when.nullable().describe("When the key is gone for good, together with everything that it encrypted."),
  exportable: z.boolean(),
  rotateDays: z.number().nullable(),
  nextRotationAt: when.nullable(),
  version: versionNumber.describe("The newest one. New things are encrypted and signed with it."),
  kmip: z
    .object({
      client: id.nullable().describe("Empty when the client was deleted. Its keys stay."),
      stage: z.enum(["preActive", "active", "deactivated", "compromised", "destroyed", "destroyedCompromised"]),
    })
    .nullable()
    .describe("Only for a key that a database or a storage system made through KMIP: who, and what it says about it."),
  approval: z
    .array(ApprovalStep)
    .describe("Who has to say yes before somebody signs. Empty means that whoever may sign signs."),
  createdAt: when,
});
export const KeyWithVersions = Key.extend({ versions: z.array(KeyVersion) });

const description = z.string().trim().max(500);
const rotateDays = z.number().int().min(1).max(3650);
const material = secret(z.string().trim().min(1).max(20_000).meta({ "x-lines": true })).describe(
  "A private key as PEM (PKCS #8), or the raw key of a symmetric algorithm as base64.",
);
const approval = z.array(ApprovalStep).max(5).describe("Who has to say yes before anything is signed with it.");
const Permit = z.object({
  id,
  who: z.string(),
  reason: z.string(),
  signatures: z.number().describe("How many it is good for."),
  used: z.number(),
  endsAt: when,
  request: id.nullable(),
});
/** A key together with whatever a program for signing needs to know about it. */
export const CodeSigner = z.object({
  id,
  name: slug,
  kind: z.enum(keyKindNames),
  version: versionNumber.describe("The one that the certificate is for. Without a certificate it is the newest."),
  publicKey: z.string().describe("SPKI as base64."),
  certificate: z.string().nullable().describe("PEM. Empty when there is none for this key, or none that is good now."),
  chain: z.string(),
  needsApproval: z.boolean(),
  createdAt: when.describe("When this version was made."),
});
const which = { version: z.coerce.number().int().min(1).optional().describe("Empty means the newest one.") };
const base = "/v1/projects/{project}/keys";
const one = `${base}/{key}` as const;

export const keys = {
  list: get(base, {
    summary: "Encryption keys of a project",
    access: "keys.read",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(Key) }),
  }),
  get: get(one, {
    summary: "One encryption key with its versions",
    access: "keys.read",
    agent: "read",
    quiet: true,
    response: KeyWithVersions,
  }),
  create: post(base, {
    summary: "Make an encryption key, or bring one along",
    access: "keys.manage",
    agent: "confirm",
    status: 201,
    body: z.object({
      name: slug,
      kind: main(z.enum(keyKindNames)).default("aes-256-gcm"),
      description: description.default(""),
      rotateDays: rotateDays.optional().describe("A new version is made after so many days. Old ones go on opening."),
      exportable: z
        .boolean()
        .default(false)
        .describe("Whether the key itself may ever leave. This can be taken back later, but not given."),
      material: material.optional(),
      approval: approval.default([]),
    }),
    response: KeyWithVersions,
  }),
  update: patch(one, {
    summary: "Change an encryption key, or turn it off and on",
    access: "keys.manage",
    agent: "confirm",
    body: z.object({
      name: slug.optional(),
      description: description.optional(),
      rotateDays: rotateDays.nullable().optional(),
      exportable: z.literal(false).optional().describe("Takes it back for ever."),
      state: z.enum(["on", "off"]).optional(),
      approval: approval.optional(),
    }),
    response: KeyWithVersions,
  }),
  delete: del(one, {
    summary: "Delete an encryption key after some days",
    access: "keys.manage",
    agent: "never",
    query: {
      days: z.coerce
        .number()
        .int()
        .min(7)
        .max(30)
        .default(30)
        .describe("Until then nothing can use it, and it can be restored."),
    },
    response: KeyWithVersions,
  }),
  restore: post(`${one}/restore`, {
    summary: "Keep an encryption key that was about to be deleted",
    access: "keys.manage",
    agent: "confirm",
    response: KeyWithVersions,
  }),
  rotate: post(`${one}/rotate`, {
    summary: "Make a new version of an encryption key",
    access: "keys.manage",
    agent: "confirm",
    body: z.object({ material: material.optional() }),
    response: KeyWithVersions,
  }),
  version: patch(`${one}/versions/{version}`, {
    summary: "Turn one version of an encryption key off or on",
    access: "keys.manage",
    agent: "confirm",
    body: z.object({ state: z.enum(["on", "off"]) }),
    response: KeyWithVersions,
  }),
  export: post(`${one}/export`, {
    summary: "Get the key itself, when it was made to be exported",
    access: "keys.export",
    agent: "never",
    sensitive: true,
    body: z.object({ version: versionNumber.optional() }),
    response: z.object({ version: versionNumber, material: secret(z.string()) }),
  }),
  publicKey: get(`${one}/public-key`, {
    summary: "The public half of an encryption key",
    access: "keys.read",
    agent: "read",
    quiet: true,
    query: which,
    response: z.object({
      version: versionNumber,
      pem: z.string(),
      jwk: z.record(z.string(), z.unknown()).nullable().describe("Empty for a key that JWK has no form for."),
    }),
  }),

  encrypt: post(`${one}/encrypt`, {
    summary: "Encrypt up to a megabyte with a key that stays here",
    access: "keys.encrypt",
    agent: "write",
    body: z.object({ text: secret(base64()).describe("What to encrypt, as base64."), context }),
    response: z.object({ ciphertext: z.string(), version: versionNumber }),
  }),
  decrypt: post(`${one}/decrypt`, {
    summary: "Decrypt what a key encrypted",
    access: "keys.decrypt",
    agent: "read",
    sensitive: true,
    body: z.object({ ciphertext: sealed, context }),
    response: z.object({ text: secret(z.string()).describe("As base64."), version: versionNumber }),
  }),
  reencrypt: post(`${one}/reencrypt`, {
    summary: "Move something encrypted to the newest version, or to another key, without showing it",
    access: "keys.decrypt",
    agent: "write",
    body: z.object({
      ciphertext: sealed,
      context,
      to: slug.optional().describe("Another key of this project. Empty means the same one."),
      newContext: z.string().max(4096).optional().describe("Empty means that the context stays as it is."),
    }),
    response: z.object({ ciphertext: z.string(), version: versionNumber }),
  }),
  dataKey: post(`${one}/data-key`, {
    summary: "Make a key to encrypt something big with on your own computer",
    access: "keys.encrypt",
    agent: "write",
    sensitive: true,
    body: z.object({
      bytes: z.union([z.literal(16), z.literal(32), z.literal(64)]).default(32),
      context,
      sealedOnly: flag.describe("Leaves the open key out, for whoever only stores it."),
    }),
    response: z.object({
      key: secret(z.string()).nullable().describe("As base64. Use it and forget it."),
      ciphertext: z.string().describe("The same key encrypted. Keep it beside your data, and `decrypt` opens it."),
      version: versionNumber,
    }),
  }),
  sign: post(`${one}/sign`, {
    summary: "Sign a message or its hash",
    access: "keys.sign",
    agent: "confirm",
    body: z
      .object({
        ...signed,
        version: versionNumber.optional().describe("Empty means the newest one. A certificate belongs to one version."),
      })
      .refine(oneOf, wantsOne),
    response: z.object({ signature: z.string().describe("As base64."), version: versionNumber }),
  }),
  signers: get("/v1/projects/{project}/signers", {
    summary: "Keys that sign, with their certificates, for programs that sign software",
    access: "keys.read",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(CodeSigner) }),
  }),
  askToSign: post(`${one}/signing-requests`, {
    summary: "Ask to sign with a key that needs a yes first",
    access: "keys.sign",
    agent: "write",
    status: 201,
    body: z.object({
      reason: main(z.string().trim().min(3).max(500)),
      signatures: z
        .number()
        .int()
        .min(1)
        .max(1000)
        .default(1)
        .describe("Some programs sign more than once for one file."),
      hours: z.number().int().min(1).max(168).default(8).describe("How long the yes is good for."),
    }),
    response: z.object({ request: id }),
  }),
  permits: get(`${one}/permits`, {
    summary: "Who may sign with a key at the moment",
    access: "keys.read",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(Permit) }),
  }),
  endPermit: del(`${one}/permits/{permit}`, {
    summary: "Take a yes to signing back",
    access: "keys.manage",
    agent: "never",
    response: done,
  }),
  certificateRequest: post(`${one}/certificate-request`, {
    summary: "Ask an authority elsewhere for a certificate for a key that stays here",
    access: "keys.manage",
    agent: "confirm",
    body: z.object({
      commonName: main(z.string().trim().min(1).max(64)),
      organization: z.string().trim().max(64).optional(),
      country: z.string().length(2).optional(),
      names: z.array(z.string().max(253)).max(100).default([]),
    }),
    response: z.object({ request: z.string().describe("PEM. Send it to the authority, and import what it answers.") }),
  }),
  verify: post(`${one}/verify`, {
    summary: "Check a signature",
    access: "keys.verify",
    agent: "read",
    body: z
      .object({
        ...signed,
        signature: base64(8192),
        version: versionNumber.optional().describe("Empty means that every version is tried."),
      })
      .refine(oneOf, wantsOne),
    response: z.object({ valid: z.boolean(), version: versionNumber.nullable() }),
  }),
  mac: post(`${one}/mac`, {
    summary: "Make the authentication code of a message",
    access: "keys.sign",
    agent: "confirm",
    body: z.object({ message: base64() }),
    response: z.object({ mac: z.string().describe("As base64."), version: versionNumber }),
  }),
  verifyMac: post(`${one}/verify-mac`, {
    summary: "Check the authentication code of a message",
    access: "keys.verify",
    agent: "read",
    body: z.object({ message: base64(), mac: base64(64), version: versionNumber.optional() }),
    response: z.object({ valid: z.boolean(), version: versionNumber.nullable() }),
  }),
  encapsulate: post(`${one}/encapsulate`, {
    summary: "Make a secret that only the holder of a key can work out",
    access: "keys.encrypt",
    agent: "write",
    sensitive: true,
    response: z.object({
      secret: secret(z.string()).describe("32 bytes as base64. Encrypt with it and forget it."),
      ciphertext: z.string().describe("Send this along. `decapsulate` makes the same secret of it."),
      version: versionNumber,
    }),
  }),
  decapsulate: post(`${one}/decapsulate`, {
    summary: "Work out the secret that somebody made with the public key",
    access: "keys.decrypt",
    agent: "read",
    sensitive: true,
    body: z.object({
      ciphertext: sealed.describe(
        "What `encapsulate` answered. From a program of your own it is `hirz:`, the version of the key, `:` and the base64.",
      ),
    }),
    response: z.object({ secret: secret(z.string()).describe("As base64."), version: versionNumber }),
  }),
};
