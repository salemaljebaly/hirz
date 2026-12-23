import type { CertificateServiceKind, CertificateServiceSettings, CertificateUsage } from "@hirz/contracts";
import type { Choices } from "../credentials";
import { ProviderError } from "../http";
import type { Service } from "../sync";

/** What an authority wants to see in DNS. `keep` is for one that it looks at again later. */
export type DnsRecord = { name: string; type: "TXT" | "CNAME"; value: string; keep?: boolean };
/** Writes the records down, and says whether everybody can see them. Asking again does no harm. */
export type Publish = (records: DnsRecord[]) => Promise<boolean>;

export type CertificateOrder = {
  /** 32 letters and digits, the same for every try of this order and for no other. */
  token: string;
  /** Missing for an authority that makes the key itself. */
  request?: string | undefined;
  names: string[];
  commonName?: string | undefined;
  days: number;
  usages: readonly CertificateUsage[];
  keyKind: string;
  /** When it was asked first. */
  since: Date;
};
/** What the other side calls the order. */
export type Reference = Record<string, unknown>;
export type Progress =
  /** `soon` when it is worth to look again within seconds. */
  | { state: "waiting"; reference: Reference; soon?: boolean; says?: string }
  /** Certificates in any order, and the private key where the authority has made it. */
  | { state: "done"; reference: Reference; pems: string[]; key?: string }
  | { state: "refused"; problem: string };
export type Signed = { pem: string; serial: string; token: string; reference: Reference };
export type RevokeReason =
  "unspecified" | "keyCompromise" | "affiliationChanged" | "superseded" | "cessationOfOperation" | "privilegeWithdrawn";

/** An authority of others. A certificate costs money or counts against a limit, so nothing is ever asked for twice. */
export type Orders = {
  /** Asks for it. This is called again only when `find` was sure that there is nothing. */
  order(order: CertificateOrder): Promise<Progress>;
  /**
   * The order of this token, after an answer that got lost. Nothing means that
   * there is none. Where nobody can tell it throws `untold`.
   */
  find(order: CertificateOrder): Promise<Progress | undefined>;
  /** Goes on with it: shows that the names are ours, and fetches the certificate. */
  look(order: CertificateOrder, reference: Reference, publish: Publish): Promise<Progress>;
  /**
   * Nobody wants it any more. `true` when nothing will come of it, and
   * otherwise it is waited for and revoked. Missing where nobody can tell.
   */
  cancel?(reference: Reference): Promise<boolean>;
  /** That it was revoked before is a good end too. */
  revoke(certificate: Signed, reason: RevokeReason): Promise<unknown>;
};
export type Ordering<S extends Service, K extends CertificateServiceKind> = {
  orders(service: S, settings: CertificateServiceSettings<K>): Orders;
  choices?: Choices<S, CertificateServiceSettings<K>>;
};
/** The service first, then the kind. */
export const ordering = <S extends Service, K extends CertificateServiceKind>(
  _kind: K,
  how: Ordering<S, K>,
): Ordering<S, K> => how;

export const untold = (title: string) =>
  new ProviderError(
    title,
    409,
    "untold",
    `The answer of ${title} got lost, and it does not tell whether it has signed. Look there before you ask again.`,
  );
export const pemsIn = (text: string) => text.match(/-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/g) ?? [];
/** The bytes of a PEM text in base64, without its first and last line. */
export const inside = (pem: string) => pem.replace(/-----[^-]+-----|\s/g, "");
/** The name that comes first, for services that have a field of its own for it. */
export const mainName = ({ commonName, names }: CertificateOrder) => commonName ?? names[0] ?? "";
/** Whether two requests ask for the same key, however they were written down. */
export const sameRequest = (one: string | undefined, other: string | undefined) =>
  !!one && !!other && inside(one) === inside(other);
/** Some answer that a certificate was revoked before, and that is what we want. */
export const already = (work: Promise<unknown>, is: (error: ProviderError) => boolean) =>
  work.catch((error) => {
    if (!(error instanceof ProviderError && is(error))) throw error;
  });
/** `KEY_COMPROMISE`, as AWS, Google and others write it. */
export const loud = (reason: string) => reason.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase();
