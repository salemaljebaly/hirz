import {
  CannotOpen,
  checksumFits,
  type HashName,
  javaChecksumFits,
  openJavaKey,
  openWithPassword,
  type PasswordLock,
} from "@hirz/crypto";
import { BadRequest, readingFrom } from "./authority";
import { type Part, partsOf, pemOf } from "./encode";
import { belongs, readCertificate, type Seen } from "./read";

/** A private key in a keystore, with its certificate. */
export type KeyEntry = {
  /** What programs call it. A file that was not made for Java may have none. */
  alias: string | null;
  certificate: Seen | null;
  /** The key in PEM. It has its own password in an old Java keystore, and that of the file in all others. */
  open(password: string): string;
};
export type Keystore = { format: "PKCS12" | "JKS"; entries: KeyEntry[] };
export class WrongPassword extends BadRequest {
  override name = "WrongPassword";
}

const keyPem = (pkcs8: Buffer) => pemOf("PRIVATE KEY", pkcs8);
const opened = <T>(work: () => T): T => {
  try {
    return work();
  } catch (error) {
    if (error instanceof CannotOpen) throw new WrongPassword("The password does not open it.");
    throw error;
  }
};

/** A keystore of Android, or a certificate with its key from the keychain of a Mac. */
export function readKeystore(bytes: Uint8Array, password: string): Keystore {
  const file = Buffer.from(bytes);
  if (file.length > 4 && file.readUInt32BE(0) === 0xfeedfeed)
    return readingFrom(() => javaIn(file, password), "This keystore is damaged.");
  return readingFrom(() => pkcs12In(file, password), "This is not a keystore: neither PKCS #12 nor JKS.");
}

const hashes: Record<string, HashName> = {
  "1.3.14.3.2.26": "sha1",
  "2.16.840.1.101.3.4.2.4": "sha224",
  "2.16.840.1.101.3.4.2.1": "sha256",
  "2.16.840.1.101.3.4.2.2": "sha384",
  "2.16.840.1.101.3.4.2.3": "sha512",
  // The same as HMAC, the way PBKDF2 names them.
  "1.2.840.113549.2.7": "sha1",
  "1.2.840.113549.2.8": "sha224",
  "1.2.840.113549.2.9": "sha256",
  "1.2.840.113549.2.10": "sha384",
  "1.2.840.113549.2.11": "sha512",
};
const oldLocks = {
  "1.2.840.113549.1.12.1.3": "3des",
  "1.2.840.113549.1.12.1.4": "3des-2",
  "1.2.840.113549.1.12.1.5": "rc2-128",
  "1.2.840.113549.1.12.1.6": "rc2-40",
} as const;
const ciphers = {
  "2.16.840.1.101.3.4.1.2": "aes-128-cbc",
  "2.16.840.1.101.3.4.1.22": "aes-192-cbc",
  "2.16.840.1.101.3.4.1.42": "aes-256-cbc",
  "1.2.840.113549.3.7": "des-ede3-cbc",
} as const;
const ids = {
  data: "1.2.840.113549.1.7.1",
  encryptedData: "1.2.840.113549.1.7.6",
  keyBag: "1.2.840.113549.1.12.10.1.1",
  lockedKeyBag: "1.2.840.113549.1.12.10.1.2",
  certificateBag: "1.2.840.113549.1.12.10.1.3",
  x509: "1.2.840.113549.1.9.22.1",
  pbes2: "1.2.840.113549.1.5.13",
  pbkdf2: "1.2.840.113549.1.5.12",
  friendlyName: "1.2.840.113549.1.9.20",
};
const numberIn = ({ content }: Part) => Number.parseInt(content.toString("hex"), 16);
const unknown = () => new BadRequest("This file is locked in a way that Hirz does not know. Export it again.");

function lockOf(algorithm: Part): PasswordLock {
  const [{ id }, parameters] = algorithm.parts as [Part, Part | undefined];
  if (!parameters) throw unknown();
  const old = oldLocks[id as keyof typeof oldLocks];
  if (old) {
    const [salt, rounds] = parameters.parts;
    return { kind: "pkcs12", cipher: old, salt: salt!.octets, rounds: numberIn(rounds!) };
  }
  if (id !== ids.pbes2) throw unknown();
  const [derive, scheme] = parameters.parts;
  const [derivation, given] = derive!.parts;
  const [cipherId, iv] = scheme!.parts;
  const cipher = ciphers[cipherId!.id as keyof typeof ciphers];
  if (derivation!.id !== ids.pbkdf2 || !cipher) throw unknown();
  const [salt, rounds, ...rest] = given!.parts;
  // Without a word about it the hash is SHA-1.
  const named = rest.find(({ tag }) => tag === 0x30);
  const hash = named ? hashes[named.parts[0]!.id] : "sha1";
  if (!hash) throw unknown();
  return { kind: "pbes2", hash, cipher, salt: salt!.octets, rounds: numberIn(rounds!), iv: iv!.octets };
}

/** PKCS #12 (RFC 7292). Read by hand, because some programs write it in BER and the schemas only take DER. */
function pkcs12In(file: Buffer, password: string): Keystore {
  const [, authSafe, mac] = partsOf(file)[0]!.parts;
  const [type, wrapped] = authSafe!.parts;
  if (type!.id !== ids.data) throw unknown();
  const safe = wrapped!.parts[0]!.octets;
  if (mac) {
    const [info, salt, rounds] = mac.parts;
    const [algorithm, sum] = info!.parts;
    const hash = hashes[algorithm!.parts[0]!.id];
    if (!hash) throw unknown();
    const about = { hash, salt: salt!.octets, rounds: rounds ? numberIn(rounds) : 1, sum: sum!.octets };
    if (!opened(() => checksumFits(password, about, safe))) throw new WrongPassword("The password does not open it.");
  }
  const bags = partsOf(safe)[0]!.parts.flatMap(({ parts: [kind, inner] }) => {
    if (kind!.id === ids.data) return partsOf(inner!.parts[0]!.octets)[0]!.parts;
    if (kind!.id !== ids.encryptedData) throw unknown();
    const [, how, locked] = inner!.parts[0]!.parts[1]!.parts;
    return partsOf(opened(() => openWithPassword(password, lockOf(how!), locked!.octets)))[0]!.parts;
  });
  const certificates = bags.flatMap(({ parts: [kind, value] }) => {
    if (kind!.id !== ids.certificateBag) return [];
    const [form, held] = value!.parts[0]!.parts;
    return form!.id === ids.x509 ? [readCertificate(held!.parts[0]!.octets)] : [];
  });
  const entries = bags.flatMap(({ parts: [kind, value, attributes] }): KeyEntry[] => {
    if (kind!.id !== ids.lockedKeyBag && kind!.id !== ids.keyBag) return [];
    const open = (given: string) => {
      if (kind!.id === ids.keyBag) return keyPem(value!.content);
      const [how, locked] = value!.parts[0]!.parts;
      return keyPem(opened(() => openWithPassword(given, lockOf(how!), locked!.octets)));
    };
    const name = attributes?.parts.find(({ parts: [id] }) => id!.id === ids.friendlyName)?.parts[1]?.parts[0]?.content;
    // Two bytes for each letter, the high one first.
    const alias = name ? Buffer.from(name).swap16().toString("utf16le") : null;
    const key = open(password);
    return [{ alias, certificate: certificates.find(({ pem }) => belongs(key, pem)) ?? null, open }];
  });
  return { format: "PKCS12", entries };
}

function javaIn(file: Buffer, password: string): Keystore {
  if (!javaChecksumFits(password, file)) throw new WrongPassword("The password does not open it.");
  let at = 4;
  const number = () => file.readUInt32BE((at += 4) - 4);
  const bytes = (length: number) => {
    if (length > file.length - at) throw new BadRequest("This keystore is damaged.");
    return file.subarray(at, (at += length));
  };
  const text = () => bytes(file.readUInt16BE((at += 2) - 2)).toString("utf8");
  const version = number();
  const certificate = () => {
    if (version === 2) text();
    return Buffer.from(bytes(number()));
  };
  const entries: KeyEntry[] = [];
  for (let left = number(); left > 0; left--) {
    const kind = number();
    const alias = text();
    bytes(8);
    if (kind === 2) {
      certificate();
      continue;
    }
    if (kind !== 1) throw new BadRequest("This keystore is damaged.");
    const [, locked] = partsOf(Buffer.from(bytes(number())))[0]!.parts;
    const chain = Array.from({ length: number() }, certificate);
    entries.push({
      alias,
      certificate: chain[0] ? readCertificate(chain[0]) : null,
      open: (given) => keyPem(opened(() => openJavaKey(given, locked!.content))),
    });
  }
  return { format: "JKS", entries };
}
