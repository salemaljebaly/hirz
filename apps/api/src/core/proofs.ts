import { X509Certificate } from "node:crypto";
import { matches } from "@hirz/permissions";
import { ask, type Fetch, soon } from "@hirz/providers";
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  customFetch,
  decodeProtectedHeader,
  errors,
  importSPKI,
  type JSONWebKeySet,
  type JWTPayload,
  type JWTVerifyGetKey,
  jwtVerify,
} from "jose";

/** Why a proof was not taken. It goes to the audit log, and not to whoever sent it. */
export class WrongProof extends Error {
  override name = "WrongProof";
}
export const wrong = (reason: string): never => {
  throw new WrongProof(reason);
};
/** Only signatures made with a private key. A shared key, or none at all, proves nothing here. */
export const algorithms = ["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA"];

const sets = new Map<string, JWTVerifyGetKey>();
/** The keys behind an address. They are kept, and looked up again when a key is not among them. */
export function keysAt(url: string, send: Fetch, ca?: string): JWTVerifyGetKey {
  const name = `${url} ${ca ?? ""}`;
  let set = sets.get(name);
  if (!set) {
    set = createRemoteJWKSet(new URL(url), {
      timeoutDuration: 5000,
      cooldownDuration: 10_000,
      [customFetch]: (input: string, init: RequestInit) => send(input, { ...init, ...(ca && { tls: { ca } }) }),
    });
    if (sets.size > 1000) sets.clear();
    sets.set(name, set);
  }
  return set;
}
/** A SPIFFE trust bundle. It names the use of a key in its own words, and holds keys of certificates too. */
export function keysOfBundle(bundle: string): JWTVerifyGetKey {
  const { keys } = JSON.parse(bundle) as JSONWebKeySet;
  return createLocalJWKSet({ keys: keys.filter((key) => key.use === "jwt-svid").map(({ use: _, ...key }) => key) });
}
const bundles = new Map<string, { until: number; text: string }>();
export async function keysOfBundleAt(url: string, send: Fetch): Promise<JWTVerifyGetKey> {
  let kept = bundles.get(url);
  if (!kept || kept.until < Date.now()) {
    const text = await ask(
      "The trust bundle",
      () => send(url, { signal: soon(5) }),
      (r) => r.text(),
    );
    kept = { until: Date.now() + 60_000, text };
    if (bundles.size > 1000) bundles.clear();
    bundles.set(url, kept);
  }
  return keysOfBundle(kept.text);
}

export type Discovery = {
  issuer: string;
  jwks_uri: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint?: string;
  token_endpoint_auth_methods_supported?: string[];
};
const documents = new Map<string, { until: number; found: Discovery }>();
/** What an issuer says about itself. The document has to be its own. */
export async function discover(issuer: string, send: Fetch, ca?: string): Promise<Discovery> {
  const kept = documents.get(issuer);
  if (kept && kept.until > Date.now()) return kept.found;
  const url = `${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`;
  const found = await ask<Discovery>("The issuer", () =>
    send(url, { signal: soon(5), ...(ca && { tls: { ca } }) } as RequestInit),
  );
  if (found.issuer !== issuer) wrong("The discovery document belongs to another issuer.");
  if (documents.size > 1000) documents.clear();
  documents.set(issuer, { until: Date.now() + 600_000, found });
  return found;
}
export const keysOfIssuer = async (issuer: string, send: Fetch, ca?: string) =>
  keysAt((await discover(issuer, send, ca)).jwks_uri, send, ca);

export type Checked = { claims: JWTPayload; until: Date };
/** Signature, issuer, audience and time, in one place for everything that signs in with a token. */
export async function checkToken(
  token: string,
  keys: JWTVerifyGetKey | Uint8Array | CryptoKey,
  expected: { issuer?: string | undefined; audiences: string[]; nonce?: string },
): Promise<Checked> {
  try {
    const { payload } = await jwtVerify(token, keys as JWTVerifyGetKey, {
      algorithms,
      audience: expected.audiences,
      ...(expected.issuer && { issuer: expected.issuer }),
      requiredClaims: ["exp"],
      clockTolerance: 30,
    });
    if (expected.nonce !== undefined && payload.nonce !== expected.nonce) wrong("The nonce is another one.");
    return { claims: payload, until: new Date(payload.exp! * 1000 + 30_000) };
  } catch (error) {
    if (error instanceof errors.JWTClaimValidationFailed) return wrong(`Claim ${error.claim}: ${error.reason}.`);
    if (error instanceof errors.JWTExpired) return wrong("The token has ended.");
    if (error instanceof errors.JOSEError) return wrong(`${error.code}.`);
    throw error;
  }
}
/** The first of several public keys that fits. */
export async function checkWithKeys(token: string, keys: string[], expected: Parameters<typeof checkToken>[2]) {
  let last: unknown;
  const { alg } = readHeader(token);
  for (const key of keys) {
    try {
      const pem = key.includes("CERTIFICATE")
        ? new X509Certificate(key).publicKey.export({ type: "spki", format: "pem" }).toString()
        : key;
      return await checkToken(token, await importSPKI(pem, alg), expected);
    } catch (error) {
      last = error;
      // Only the key was wrong: another one may fit. Anything else stays wrong.
      if (!(error instanceof WrongProof) || !/SIGNATURE/.test(error.message)) {
        if (error instanceof WrongProof) throw error;
      }
    }
  }
  if (last instanceof WrongProof) throw last;
  return wrong("No key fits this token.");
}
export function readHeader(token: string) {
  try {
    const header = decodeProtectedHeader(token);
    if (!header.alg || !algorithms.includes(header.alg)) return wrong(`The algorithm ${header.alg} is not taken.`);
    return header as typeof header & { alg: string };
  } catch (error) {
    if (error instanceof WrongProof) throw error;
    return wrong("This is not a signed token.");
  }
}

export const oneOf = (patterns: readonly string[], values: readonly string[]) =>
  patterns.some((pattern) => values.some((value) => matches(pattern.replaceAll("*", "**"), value)));
/** Every claim that is asked for has to be there with one of the wanted values. `a.b` looks inside. */
export function needClaims(wanted: Record<string, string[]>, claims: Record<string, unknown>) {
  for (const [path, patterns] of Object.entries(wanted)) {
    const value =
      claims[path] ?? path.split(".").reduce<unknown>((at, key) => (at as Record<string, unknown>)?.[key], claims);
    const values = (Array.isArray(value) ? value : [value]).filter((v) => v !== undefined && v !== null).map(String);
    if (!oneOf(patterns, values)) wrong(`Claim ${path} does not fit.`);
  }
}

const clientUse = "1.3.6.1.5.5.7.3.2";
/** A certificate and what stands between it and one of ours. Every link is checked: signature, dates, and the right to issue. */
export function checkChain(chain: X509Certificate[], roots: X509Certificate[], now = Date.now()): X509Certificate {
  const [leaf, ...between] = chain;
  if (!leaf || chain.length > 6) return wrong("There is no usable certificate.");
  const live = (cert: X509Certificate) => {
    if (now < Date.parse(cert.validFrom) || now > Date.parse(cert.validTo)) wrong("A certificate is not valid now.");
  };
  live(leaf);
  if (leaf.ca) wrong("A certificate authority cannot sign itself in.");
  if (leaf.keyUsage?.length && !leaf.keyUsage.includes(clientUse)) wrong("The certificate is not made for signing in.");
  let current = leaf;
  const left = [...between];
  for (let step = 0; step < 6; step++) {
    const issued = (by: X509Certificate) => by.ca && current.checkIssued(by) && current.verify(by.publicKey);
    const root = roots.find(issued);
    if (root) {
      live(root);
      return leaf;
    }
    const at = left.findIndex(issued);
    if (at < 0) return wrong("The certificate was not issued by the expected authority.");
    current = left.splice(at, 1)[0]!;
    live(current);
  }
  return wrong("The chain of certificates is too long.");
}
export const certificatesIn = (text: string) =>
  (text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? []).map(
    (pem) => new X509Certificate(pem),
  );
