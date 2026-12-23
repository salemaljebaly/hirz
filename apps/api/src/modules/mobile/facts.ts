import { X509Certificate } from "node:crypto";
import { BadRequest, type Keystore, readKeystore, readProfile, type Seen, WrongPassword } from "@hirz/certificates";
import { type Answer, androidNames, type contract, iosNames, isProfileName, type MobileApp } from "@hirz/contracts";

/** One secret of the folder. Without `value` the person who asks may not read it. */
export type Held = {
  name: string;
  file: { name: string; size: number } | null;
  value?: string;
  /** The place that it is imported from. */
  from?: string | null | undefined;
};
type Problem = NonNullable<MobileApp["android"]>["problems"][number];
type Key = NonNullable<NonNullable<MobileApp["android"]>["key"]>;
type Profile = NonNullable<NonNullable<MobileApp["ios"]>["profiles"][number]["profile"]>;

const day = 86_400_000;
export const soon = 30;
export const daysLeft = (until: string) => Math.ceil((new Date(until).getTime() - Date.now()) / day);
export const bytesOf = (value: string) => Buffer.from(value, "base64");

function keyOf(alias: string | null, certificate: Seen): Key {
  const { subject, pem, until } = certificate;
  return {
    alias,
    owner: subject.commonName ?? subject.organization ?? "",
    // Apple writes the team into the unit. Elsewhere it is any word.
    team: isFromApple(certificate) ? (subject.unit ?? null) : null,
    sha1: new X509Certificate(pem).fingerprint,
    sha256: certificate.fingerprint,
    until: until.toISOString(),
  };
}
const isFromApple = ({ subject: { commonName = "", unit = "" } }: Seen) =>
  /^(Apple|iPhone|iOS|Mac|Developer ID)\b.*: /.test(commonName) && /^[A-Z0-9]{10}$/.test(unit);

export function profileOf(bytes: Buffer): Profile & { certificates: string[]; udids: string[] } {
  const { from: _, until, ...profile } = readProfile(bytes);
  return { ...profile, until: until.toISOString() };
}
/** The address of a Google service account, from the JSON that Google gives. */
export function playAccountOf(bytes: Buffer): string | null {
  try {
    const { type, client_email: account, private_key: key } = JSON.parse(bytes.toString("utf8"));
    return type === "service_account" && typeof account === "string" && typeof key === "string" ? account : null;
  } catch {
    return null;
  }
}
const isStoreKey = (bytes: Buffer) => /^\s*-----BEGIN (PRIVATE) KEY-----\s/.test(bytes.toString("utf8"));
/** Apple names the file after the key: `AuthKey_2X9R4HXF34.p8`. */
export const keyIdIn = (file: string) => /^(?:Auth|Api|Subscription)Key_([A-Z0-9]{10})\.p8$/i.exec(file)?.[1] ?? null;

export type Opened = { store: Keystore } | { problem: "needs-password" | "wrong-password" | "unreadable" };
export function open(bytes: Buffer, password: string | undefined): Opened {
  try {
    return { store: readKeystore(bytes, password ?? "") };
  } catch (error) {
    if (error instanceof WrongPassword) return { problem: password ? "wrong-password" : "needs-password" };
    if (error instanceof BadRequest) return { problem: "unreadable" };
    throw error;
  }
}

/** What somebody brought, before it is kept. */
type Looked = Answer<typeof contract.mobile.check>;
export function look(name: string, bytes: Buffer, password?: string): Looked {
  const nothing: Looked = { kind: "unknown", opened: true, keys: [], profile: null, account: null, keyId: null };
  if (isStoreKey(bytes)) return { ...nothing, kind: "store-key", keyId: keyIdIn(name) };
  const account = playAccountOf(bytes);
  if (account) return { ...nothing, kind: "play-account", account };
  try {
    const { certificates: _, udids: __, ...profile } = profileOf(bytes);
    return { ...nothing, kind: "profile", profile };
  } catch (error) {
    if (!(error instanceof BadRequest)) throw error;
  }
  const opened = open(bytes, password);
  if ("problem" in opened) {
    if (opened.problem === "unreadable") return nothing;
    return { ...nothing, kind: /\.(p12|pfx)$/i.test(name) ? "certificate" : "keystore", opened: false };
  }
  const { format, entries } = opened.store;
  const seen = entries.flatMap(({ certificate }) => certificate ?? []);
  return {
    ...nothing,
    kind: format === "PKCS12" && seen.some(isFromApple) ? "certificate" : "keystore",
    keys: entries.flatMap(({ alias, certificate }) => (certificate ? [keyOf(alias, certificate)] : [])),
  };
}

type Folder = Map<string, Held>;
const ending = (secret: string, until: string): Problem[] => {
  const left = daysLeft(until);
  return left <= 0 ? [{ code: "ended", secret }] : left <= soon ? [{ code: "ends-soon", secret }] : [];
};
/** The bytes of a file, or why there are none. */
function bytesIn(held: Held, problems: Problem[]): Buffer | undefined {
  if (!held.file) problems.push({ code: "not-a-file", secret: held.name });
  else if (held.value === undefined) problems.push({ code: "not-allowed", secret: held.name });
  else return bytesOf(held.value);
}
function storeIn(folder: Folder, held: Held, passwordName: string, problems: Problem[]): Keystore | undefined {
  const bytes = bytesIn(held, problems);
  if (!bytes) return;
  const password = folder.get(passwordName);
  if (password && password.value === undefined) {
    problems.push({ code: "not-allowed", secret: passwordName });
    return;
  }
  const opened = open(bytes, password?.value);
  if ("store" in opened) return opened.store;
  problems.push({ code: opened.problem, secret: opened.problem === "unreadable" ? held.name : passwordName });
}

export function androidIn(folder: Folder): MobileApp["android"] {
  const names = androidNames;
  const [held, account] = [folder.get(names.keystore), folder.get(names.play)];
  if (!held && !account) return null;
  const problems: Problem[] = [];
  const found: NonNullable<MobileApp["android"]> = {
    file: held?.file ?? null,
    key: null,
    aliases: [],
    play: null,
    problems,
  };
  if (account) {
    const bytes = bytesIn(account, problems);
    const address = bytes ? playAccountOf(bytes) : null;
    if (bytes && !address) problems.push({ code: "unreadable", secret: names.play });
    if (account.file) found.play = { file: account.file, account: address };
  }
  const store = held && storeIn(folder, held, names.password, problems);
  if (!store) return found;
  found.aliases = store.entries.flatMap(({ alias }) => alias ?? []);
  const alias = folder.get(names.alias)?.value;
  const entry = store.entries.find((one) => sameAlias(one.alias, alias));
  if (!store.entries.length) problems.push({ code: "no-key", secret: names.keystore });
  else if (!alias) problems.push({ code: "needs-alias", secret: names.alias });
  else if (!entry) problems.push({ code: "no-such-key", secret: names.alias });
  if (!entry) return found;
  if (entry.certificate) {
    found.key = keyOf(entry.alias, entry.certificate);
    problems.push(...ending(names.keystore, found.key.until));
  }
  try {
    entry.open(folder.get(names.keyPassword)?.value ?? folder.get(names.password)?.value ?? "");
  } catch (error) {
    if (!(error instanceof WrongPassword)) throw error;
    problems.push({ code: "wrong-key-password", secret: names.keyPassword });
  }
  return found;
}
/** Java does not see capitals in an alias. */
export const sameAlias = (one: string | null, other: string | undefined) =>
  one?.toLowerCase() === other?.toLowerCase() && !!other;

export function iosIn(folder: Folder): MobileApp["ios"] {
  const names = iosNames;
  const [held, key] = [folder.get(names.certificate), folder.get(names.storeKey)];
  const profiles = [...folder.values()].filter(({ name }) => isProfileName(name));
  if (!held && !key && !profiles.length) return null;
  const problems: Problem[] = [];
  const found: NonNullable<MobileApp["ios"]> = {
    file: held?.file ?? null,
    certificate: null,
    profiles: [],
    store: null,
    problems,
  };
  const store = held && storeIn(folder, held, names.password, problems);
  if (store) {
    const own = store.entries.find(({ certificate }) => certificate);
    if (own?.certificate) {
      found.certificate = keyOf(own.alias, own.certificate);
      problems.push(...ending(names.certificate, found.certificate.until));
    } else problems.push({ code: "no-key", secret: names.certificate });
  }
  for (const one of profiles) {
    const bytes = bytesIn(one, problems);
    let profile: Profile | null = null;
    if (bytes) {
      try {
        const { certificates, udids: _, ...facts } = profileOf(bytes);
        profile = facts;
        problems.push(...ending(one.name, facts.until));
        const { certificate } = found;
        if (certificate?.team && certificate.team !== facts.team.id)
          problems.push({ code: "other-team", secret: one.name });
        else if (certificate && !certificates.includes(certificate.sha256))
          problems.push({ code: "other-certificate", secret: one.name });
      } catch (error) {
        if (!(error instanceof BadRequest)) throw error;
        problems.push({ code: "unreadable", secret: one.name });
      }
    }
    if (one.file) found.profiles.push({ secret: one.name, file: one.file, profile });
  }
  if (key) {
    const bytes = bytesIn(key, problems);
    if (bytes && !isStoreKey(bytes)) problems.push({ code: "unreadable", secret: names.storeKey });
    const [keyId, issuer] = [folder.get(names.storeKeyId), folder.get(names.storeIssuer)];
    if (!keyId) problems.push({ code: "needs-key-id", secret: names.storeKeyId });
    if (!issuer) problems.push({ code: "needs-issuer", secret: names.storeIssuer });
    if (key.file) found.store = { file: key.file, keyId: keyId?.value ?? null };
  }
  return found;
}
