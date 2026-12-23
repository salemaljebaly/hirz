import type { DeliveryKind, DeliverySettings } from "@hirz/contracts";
import type { Choices } from "../credentials";
import { ProviderError } from "../http";
import type { Service } from "../sync";

/** One version of a certificate with everything that a server needs. */
export type Bundle = {
  version: number;
  names: string[];
  keyKind: string;
  certificate: string;
  /** Those between it and the root, as PEM. The root is not among them. */
  chain: string;
  key: string;
  serial: string;
  /** SHA-256, small letters without colons. */
  fingerprint: string;
  endsAt: Date;
  /** As PKCS #12 in base64. */
  pfx(password: string): Promise<string>;
};
/** What the other side calls something that we have put there. */
export type Reference = Record<string, unknown>;
/** What a place shows of the certificate that it uses. Every service tells something else. */
export type Shown = {
  name?: string | undefined;
  pem?: string | undefined;
  serial?: string | undefined;
  sha1?: string | undefined;
  sha256?: string | undefined;
  endsAt?: Date | undefined;
  /** The service tells nothing about the certificate, only that it uses what was put there last. */
  ours?: boolean | undefined;
};
/**
 * A place that shows a certificate to others. The order is always the same:
 * the new one is laid beside the old one, then it is used, then somebody looks
 * whether it is, and only then the old one goes.
 */
export type Destination = {
  /** The certificate that counts there now. `last` is what we have put there last. */
  serving(last: Reference | undefined): Promise<Shown | undefined>;
  /**
   * Lays it there. A service that holds only one takes it in place of the old
   * one, in one step. This is called again when an answer got lost.
   */
  put(bundle: Bundle, last: Reference | undefined): Promise<Reference>;
  /** Uses it from now on. Doing so twice does no harm. */
  use?(now: Reference, old: Reference[]): Promise<unknown>;
  /** Takes away one of ours that is not used any more. */
  remove?(old: Reference): Promise<unknown>;
};
export type Own = {
  /** The same for every version, and no other delivery has it. */
  id: string;
  keyKind: string;
};
export type Delivering<S extends Service, K extends DeliveryKind> = {
  to(service: S, settings: DeliverySettings<K>, own: Own): Destination;
  choices?: Choices<S, DeliverySettings<K>>;
};
/** The service first, then the kind. */
export const delivering = <S extends Service, K extends DeliveryKind>(
  _kind: K,
  how: Delivering<S, K>,
): Delivering<S, K> => how;

/** The name that a version has, where the old one lies beside the new one. */
export const nameOf = (base: string | undefined, { version }: Bundle) => `${base}-v${version}`;
export const whole = ({ certificate, chain }: Bundle) => `${certificate.trim()}\n${chain}`;
export const base64 = (text: string) => Buffer.from(text).toString("base64");
/** Certificates of authorities lie there once for everybody, under a name that says which one it is. */
export const authorityName = (fingerprint: string) => `hirz-ca-${fingerprint.slice(0, 16)}`;
export const isCurve = (keyKind: string) => keyKind.startsWith("ecdsa");
export const taken = (title: string, name: string) =>
  new ProviderError(title, 409, "taken", `Something else at ${title} has the name ${name} already.`);
export const noKeyLike = (title: string, there: string) =>
  new ProviderError(
    title,
    400,
    "key_kind",
    `The certificate at ${title} has a key of the kind ${there}, and it takes only the same kind in its place.`,
  );
/** Asks until there is an answer. The service gets longer to rest each time. */
export async function until<T>(title: string, seconds: number, ask: () => Promise<T | undefined>): Promise<T> {
  const end = Date.now() + seconds * 1000;
  for (let rest = 500; ; rest = Math.min(rest * 1.5, 10_000)) {
    const answer = await ask();
    if (answer !== undefined) return answer;
    if (Date.now() + rest > end)
      throw new ProviderError(title, 0, "no_answer", `${title} is still working on it after ${seconds} seconds.`);
    await Bun.sleep(rest);
  }
}
