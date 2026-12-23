import { createHash, createPublicKey, type KeyObject, randomBytes, X509Certificate } from "node:crypto";
import { AsnConvert } from "@peculiar/asn1-schema";
import {
  AccessDescription,
  AuthorityInfoAccessSyntax,
  AuthorityKeyIdentifier,
  BasicConstraints,
  Certificate,
  CRLDistributionPoints,
  DistributionPoint,
  DistributionPointName,
  ExtendedKeyUsage,
  type Extension,
  Extensions,
  GeneralSubtree,
  GeneralSubtrees,
  id_ad_caIssuers,
  id_ad_ocsp,
  id_ce_authorityKeyIdentifier,
  id_ce_basicConstraints,
  id_ce_cRLDistributionPoints,
  id_ce_extKeyUsage,
  id_ce_keyUsage,
  id_ce_nameConstraints,
  id_ce_subjectAltName,
  id_ce_subjectKeyIdentifier,
  id_kp_clientAuth,
  id_kp_codeSigning,
  id_kp_emailProtection,
  id_kp_serverAuth,
  id_kp_timeStamping,
  id_pe_authorityInfoAccess,
  KeyIdentifier,
  KeyUsage,
  KeyUsageFlags,
  type Name,
  NameConstraints,
  SubjectAlternativeName,
  SubjectKeyIdentifier,
  TBSCertificate,
  Validity,
} from "@peculiar/asn1-x509";
import { bytesOf, der, extension, generalName, nameOf, pemOf, publicInfo, type Subject } from "./encode";
import { type Kind, newPair, Signer } from "./kinds";
import { type Limits, limitType } from "./names";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const usages = {
  server: id_kp_serverAuth,
  client: id_kp_clientAuth,
  code: id_kp_codeSigning,
  email: id_kp_emailProtection,
  time: id_kp_timeStamping,
} as const;
export type Usage = keyof typeof usages;
/** The way programs print it: `AB:CD:…`. */
export const fingerprintOf = (certificate: string | Uint8Array) =>
  new X509Certificate(bytesOf(certificate)).fingerprint256;

/** Where a certificate says that its issuer and what it took back can be found. */
export type Places = { issuer: string; revoked: string; ocsp: string };
type What = {
  /** The name, or everything that is known about who it is for. */
  name: string | Subject;
  key: KeyObject;
  days: number;
  from?: Date;
  places?: Places | undefined;
};
export type LeafWish = What & {
  for: Usage | Usage[];
  /** Host names, addresses, mail addresses and URIs. Each is written as what it is. */
  names?: string[];
};
export type AuthorityWish = What & {
  /** How many authorities may stand below it. Empty means any number. */
  pathLength?: number | null | undefined;
  limits?: Limits | undefined;
};

const keyId = (key: KeyObject) =>
  new Uint8Array(
    createHash("sha1")
      .update(new Uint8Array(publicInfo(key).subjectPublicKey))
      .digest(),
  );
/** Always positive, never the same twice, and without a zero in front. */
function serialNumber() {
  const bytes = new Uint8Array(randomBytes(16));
  bytes[0] = (bytes[0]! & 0x3f) | 0x40;
  return bytes.buffer;
}
const subtrees = (limits: string[]) =>
  new GeneralSubtrees(limits.map((limit) => new GeneralSubtree({ base: generalNameOf(limit) })));
const generalNameOf = (limit: string) => {
  const base = generalName(limit);
  if (limitType(limit) === "ip") return Object.assign(generalName("0.0.0.0"), { iPAddress: limit });
  // Without the sign in front it means every address of this host.
  return limitType(limit) === "email" ? Object.assign(generalName("a@b"), { rfc822Name: limit.slice(1) }) : base;
};
const everyAddress = ["0.0.0.0/0", "::/0"];
function limitsExtension({ permitted, excluded }: Limits) {
  // A kind that is not named would be allowed whole, and a list of hosts does not mean every address.
  const noAddress = permitted.length > 0 && !permitted.some((limit) => limitType(limit) === "ip");
  const refused = [...excluded, ...(noAddress ? everyAddress : [])];
  return extension(
    id_ce_nameConstraints,
    new NameConstraints({
      ...(permitted.length && { permittedSubtrees: subtrees(permitted) }),
      ...(refused.length && { excludedSubtrees: subtrees(refused) }),
    }),
    true,
  );
}
function placesExtensions({ issuer, revoked, ocsp }: Places) {
  const at = (accessMethod: string, url: string) =>
    new AccessDescription({ accessMethod, accessLocation: generalName(url) });
  const point = new DistributionPoint({
    distributionPoint: new DistributionPointName({ fullName: [generalName(revoked)] }),
  });
  return [
    extension(id_ce_cRLDistributionPoints, new CRLDistributionPoints([point])),
    extension(
      id_pe_authorityInfoAccess,
      new AuthorityInfoAccessSyntax([at(id_ad_ocsp, ocsp), at(id_ad_caIssuers, issuer)]),
    ),
  ];
}
const authorityExtensions = ({ pathLength, limits }: Pick<AuthorityWish, "pathLength" | "limits">) => [
  extension(
    id_ce_basicConstraints,
    new BasicConstraints({ cA: true, ...(typeof pathLength === "number" && { pathLenConstraint: pathLength }) }),
    true,
  ),
  extension(
    id_ce_keyUsage,
    new KeyUsage(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign | KeyUsageFlags.digitalSignature),
    true,
  ),
  ...(limits?.permitted.length || limits?.excluded.length ? [limitsExtension(limits)] : []),
];

/** An authority: its certificate, and the key that signs others with it. */
export class Authority {
  readonly #own: Certificate;
  private constructor(
    readonly certificate: string,
    readonly signer: Signer,
  ) {
    this.#own = AsnConvert.parse(bytesOf(certificate), Certificate);
  }
  get key() {
    return this.signer.pem;
  }
  get kind() {
    return this.signer.kind;
  }
  get fingerprint() {
    return fingerprintOf(this.certificate);
  }
  /** Its name, exactly as it stands in its certificate. */
  get name(): Name {
    return this.#own.tbsCertificate.subject;
  }
  get until() {
    return this.#own.tbsCertificate.validity.notAfter.getTime().getTime();
  }
  /** What others call its key. An authority from elsewhere may have made it another way than we do. */
  get keyId(): Uint8Array {
    const found = this.#own.tbsCertificate.extensions?.find(({ extnID }) => extnID === id_ce_subjectKeyIdentifier);
    return found
      ? new Uint8Array(AsnConvert.parse(found.extnValue.buffer, SubjectKeyIdentifier).buffer)
      : keyId(this.signer.publicKey);
  }

  /** An authority of its own, which nobody stands above. */
  static async make(
    name: string | Subject,
    kind: Kind = "ecdsa-p256",
    days = 3650,
    more: Pick<AuthorityWish, "pathLength" | "limits"> & { key?: string } = { pathLength: 0 },
  ): Promise<Authority> {
    const signer = new Signer(more.key ?? (await newPair(kind)).key);
    const subject = nameOf(typeof name === "string" ? { commonName: name } : name);
    return new Authority(
      write(signer, subject, {
        subject,
        key: signer.publicKey,
        days,
        extensions: [
          ...authorityExtensions(more),
          extension(id_ce_subjectKeyIdentifier, new SubjectKeyIdentifier(keyId(signer.publicKey))),
        ],
      }),
      signer,
    );
  }
  static read({ certificate, key }: { certificate: string; key: string }): Authority {
    const signer = new Signer(key);
    if (!createPublicKey(certificate).equals(signer.publicKey))
      throw new BadRequest("This key does not belong to the certificate.");
    return new Authority(certificate, signer);
  }

  /** Signs for a public key. A certificate never outlives its authority. */
  sign({ name, names = [], for: use, ...what }: LeafWish): string {
    const wanted = [use].flat();
    // Only an RSA key is also used to encrypt the first secret of a connection.
    const encrypts = what.key.asymmetricKeyType === "rsa" && wanted.some((one) => one === "server" || one === "email");
    const purposes = new ExtendedKeyUsage(wanted.map((one) => usages[one]));
    const subject = typeof name === "string" ? { commonName: name } : name;
    // A longer common name is not allowed, and the names say it anyway.
    const { commonName = "", ...rest } = subject;
    const written = nameOf(commonName.length > 64 ? rest : subject);
    return this.#certify(what, written, [
      extension(
        id_ce_keyUsage,
        new KeyUsage(KeyUsageFlags.digitalSignature | (encrypts ? KeyUsageFlags.keyEncipherment : 0)),
        true,
      ),
      extension(id_ce_extKeyUsage, purposes, wanted.length === 1 && wanted[0] === "time"),
      ...(names.length
        ? [extension(id_ce_subjectAltName, new SubjectAlternativeName(names.map(generalName)), !written.length)]
        : []),
    ]);
  }
  /** Signs for a key that only takes messages for this authority, and has nothing to do anywhere else. */
  signReceiver({ name, ...what }: What): string {
    const subject = nameOf(typeof name === "string" ? { commonName: name } : name);
    const use = KeyUsageFlags.digitalSignature | KeyUsageFlags.keyEncipherment;
    return this.#certify(what, subject, [extension(id_ce_keyUsage, new KeyUsage(use), true)]);
  }
  /** Signs for another authority, which then stands below this one. */
  signAuthority({ name, pathLength, limits, ...what }: AuthorityWish): string {
    const subject = nameOf(typeof name === "string" ? { commonName: name } : name);
    return this.#certify(what, subject, authorityExtensions({ pathLength, limits }));
  }
  #certify({ key, days, from, places }: Omit<What, "name">, subject: Name, extensions: Extension[]) {
    return write(this.signer, this.name, {
      subject,
      key,
      days,
      from,
      atMost: this.until,
      extensions: [
        ...extensions,
        extension(id_ce_subjectKeyIdentifier, new SubjectKeyIdentifier(keyId(key))),
        extension(
          id_ce_authorityKeyIdentifier,
          new AuthorityKeyIdentifier({ keyIdentifier: new KeyIdentifier(this.keyId) }),
        ),
        ...(places ? placesExtensions(places) : []),
      ],
    });
  }
}

type Content = {
  subject: Name;
  key: KeyObject;
  days: number;
  from?: Date | undefined;
  atMost?: number;
  extensions: Extension[];
};
function write(signer: Signer, issuer: Name, { subject, key, days, from, atMost, extensions }: Content) {
  // The clock of whoever checks it may be a little behind.
  const start = from?.getTime() ?? Date.now() - HOUR;
  const end = Math.min((from?.getTime() ?? Date.now()) + days * DAY, atMost ?? Number.POSITIVE_INFINITY);
  const whole = (time: number) => new Date(Math.floor(time / 1000) * 1000);
  const content = new TBSCertificate({
    version: 2,
    serialNumber: serialNumber(),
    signature: signer.algorithm,
    issuer,
    subject,
    validity: new Validity({ notBefore: whole(start), notAfter: whole(end) }),
    subjectPublicKeyInfo: publicInfo(key),
    extensions: new Extensions(extensions),
  });
  const bytes = der(content);
  const certificate = new Certificate({
    tbsCertificate: content,
    signatureAlgorithm: signer.algorithm,
    signatureValue: signer.sign(bytes).buffer,
  });
  return pemOf("CERTIFICATE", der(certificate));
}

/** Reads what a stranger sent. Whatever goes wrong in there is wrong with that, and not with us. */
export function readingFrom<T>(work: () => T, otherwise: string): T {
  try {
    return work();
  } catch (error) {
    throw error instanceof BadRequest ? error : new BadRequest(otherwise);
  }
}
export class BadRequest extends Error {
  override name = "BadRequest";
}
