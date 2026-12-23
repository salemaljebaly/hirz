import { createPublicKey } from "node:crypto";
import {
  Authority,
  BadRequest,
  type Kind,
  type Limits,
  newPair,
  outside,
  type Places,
  type Reason,
  type Revoked,
  readCertificate,
  revocationList,
  type Seen,
  writeRequest,
} from "@hirz/certificates";
import {
  authorityVersions,
  type CertificateSubject,
  certificateAuthorities,
  certificateVersions,
  type Transaction,
} from "@hirz/db";
import { and, desc, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Context, Services } from "../../core/context";
import { notFound, Refusal } from "../../core/errors";

export type AuthorityRow = typeof certificateAuthorities.$inferSelect;
export type AuthorityVersion = typeof authorityVersions.$inferSelect;
type Inside = Pick<Context, "tx" | "project" | "services">;

export const DAY = 86_400_000;
export const wrong = (field: string, problem: string) =>
  new Refusal("invalid_request", problem, { problems: [{ field: `body.${field}`, problem }] });
/** Reads something that somebody brought, and says at which field it was wrong. */
export function reading<T>(field: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof BadRequest) throw wrong(field, error.message);
    throw error;
  }
}

/** Where the private key of an authority belongs. A new certificate for the same key keeps the place. */
export const authorityPlace = (authority: string, keyVersion: number) => ({
  use: "authority",
  authority,
  key: keyVersion,
});
export function placesOf({ settings }: Pick<Services, "settings">, id: string, keyVersion: number): Places {
  const base = `${settings.HIRZ_PKI_URL ?? settings.HIRZ_URL.replace(/^https:/, "http:")}/pki/${id}/${keyVersion}`;
  return { issuer: `${base}/ca.cer`, revoked: `${base}/revoked.crl`, ocsp: `${base}/ocsp` };
}

export async function authorityOf(ctx: Inside, name: string, lock = false): Promise<AuthorityRow> {
  const query = ctx.tx
    .select()
    .from(certificateAuthorities)
    .where(
      and(
        eq(certificateAuthorities.projectId, ctx.project.row.id),
        sql`(${certificateAuthorities.id}::text = ${name} or ${certificateAuthorities.name} = ${name})`,
      ),
    )
    .orderBy(desc(sql`${certificateAuthorities.id}::text = ${name}`))
    .limit(1);
  const [row] = await (lock ? query.for("update") : query);
  if (!row) throw notFound("The authority");
  return row;
}
export async function versionOf(tx: Transaction, authority: string, version: number) {
  const [row] = await tx
    .select()
    .from(authorityVersions)
    .where(and(eq(authorityVersions.authorityId, authority), eq(authorityVersions.version, version)));
  return row;
}

export type Ready = {
  row: AuthorityRow;
  version: AuthorityVersion & { certificate: string };
  /** Itself first, and then everybody above it. Each of them limits what it may sign. */
  above: Seen[];
  open(): Promise<Authority>;
};
/** An authority that signs right now, or a sentence that says why it does not. */
export async function readyAuthority(ctx: Inside, row: AuthorityRow): Promise<Ready> {
  const no = (why: string) => new Refusal("conflict", `The authority ${row.name} ${why}`, { authority: row.id });
  if (row.state === "off") throw no("is turned off.");
  if (row.kind === "service") throw no("belongs to somebody else, and only signs certificates that are ordered there.");
  const version = await versionOf(ctx.tx, row.id, row.version);
  if (!version?.certificate) throw no("still waits for its certificate.");
  if (version.revokedAt) throw no("was revoked. Renew it first.");
  if (version.endsAt! <= new Date()) throw no("has ended. Renew it first.");
  const { certificate } = version;
  return {
    row,
    version: { ...version, certificate },
    above: [certificate, ...pemsIn(version.chain)].map((pem) => readCertificate(pem)),
    open: () => openAuthority(ctx, { ...version, certificate }),
  };
}
export const pemsIn = (text: string) =>
  text.match(/-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----\n?/g) ?? [];
export const openAuthority = async (
  { project }: Pick<Context, "project">,
  { authorityId, keyVersion, sealed, certificate }: AuthorityVersion & { certificate: string },
) =>
  Authority.read({
    certificate,
    key: (await project.keys(sealed)).open(sealed, authorityPlace(authorityId, keyVersion)).toString("utf8"),
  });

/** Names that one of these authorities does not allow, with the one that says so. */
export function refusedBy(above: Seen[], names: string[]): { names: string[]; by: string } | undefined {
  for (const { authority, subject } of above) {
    const refused = authority ? outside(names, authority) : names;
    if (refused.length) return { names: refused, by: subject.commonName ?? "" };
  }
  return;
}

type NewVersion = {
  key: string;
  keyVersion: number;
  issuer?: { id: string; keyVersion: number } | undefined;
  request?: string;
  certificate?: string;
  chain?: string;
};
/** Writes down a version, and makes it the one that signs when it has a certificate. */
export async function addAuthorityVersion(
  ctx: Inside,
  row: AuthorityRow,
  { key, keyVersion, issuer, request, certificate, chain = "" }: NewVersion,
): Promise<AuthorityRow> {
  const [{ last } = { last: 0 }] = await ctx.tx
    .select({ last: sql<number>`coalesce(max(${authorityVersions.version}), 0)` })
    .from(authorityVersions)
    .where(eq(authorityVersions.authorityId, row.id));
  const seen = certificate ? readCertificate(certificate) : undefined;
  const keys = await ctx.project.keys();
  const version = last + 1;
  await ctx.tx.insert(authorityVersions).values({
    authorityId: row.id,
    orgId: row.orgId,
    version,
    keyVersion,
    request: request ?? null,
    chain,
    sealed: keys.seal(key, authorityPlace(row.id, keyVersion)),
    issuerId: issuer?.id ?? null,
    issuerKeyVersion: issuer?.keyVersion ?? null,
    ...(seen && factsOf(seen)),
  });
  return seen ? useVersion(ctx, row, { version, keyVersion, seen }) : row;
}
export const factsOf = ({ pem, serial, fingerprint, from, until }: Seen) => ({
  certificate: pem,
  serial,
  fingerprint,
  startsAt: from,
  endsAt: until,
});
/** The version that signs from now on. Its list is there from the first second, because its certificates name it. */
export async function useVersion(
  ctx: Inside,
  row: AuthorityRow,
  { version, keyVersion, seen }: { version: number; keyVersion: number; seen: Seen },
) {
  // Two thirds of its life. Nobody can renew a root for the others, so for it this is only told.
  const middle = new Date(seen.from.getTime() + ((seen.until.getTime() - seen.from.getTime()) * 2) / 3);
  const [next] = await ctx.tx
    .update(certificateAuthorities)
    .set({
      version,
      nextRenewalAt: row.kind === "intermediate" ? middle : null,
      toldDays: null,
      problem: null,
    })
    .where(eq(certificateAuthorities.id, row.id))
    .returning();
  await writeList(ctx, row.id, keyVersion);
  return next!;
}

/** The newest certificate of a key: everybody who checks a list or an answer knows the signer by its key. */
export async function signerOf(tx: Transaction, authority: string, keyVersion: number) {
  const [row] = await tx
    .select()
    .from(authorityVersions)
    .where(
      and(
        eq(authorityVersions.authorityId, authority),
        eq(authorityVersions.keyVersion, keyVersion),
        isNotNull(authorityVersions.certificate),
      ),
    )
    .orderBy(desc(authorityVersions.version))
    .limit(1);
  return row as (AuthorityVersion & { certificate: string }) | undefined;
}

export const listDays = 2;
/**
 * Signs the list of what a key took back, once for everybody who asks. What
 * has ended stays on it for a while, as RFC 5280 wants it.
 */
export async function writeList(ctx: Inside, authority: string, keyVersion: number) {
  // One after the other, so a number is never given twice and no list misses what the one before it had.
  await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`list/${authority}/${keyVersion}`}, 0))`);
  const signer = await signerOf(ctx.tx, authority, keyVersion);
  if (!signer) return;
  const recent = new Date(Date.now() - listDays * DAY);
  const mine = ctx.tx
    .select({
      serial: certificateVersions.serial,
      at: certificateVersions.revokedAt,
      reason: certificateVersions.reason,
    })
    .from(certificateVersions)
    .where(
      and(
        eq(certificateVersions.authorityId, authority),
        eq(certificateVersions.keyVersion, keyVersion),
        isNotNull(certificateVersions.revokedAt),
        gt(certificateVersions.endsAt, recent),
      ),
    );
  const below = ctx.tx
    .select({ serial: authorityVersions.serial, at: authorityVersions.revokedAt, reason: authorityVersions.reason })
    .from(authorityVersions)
    .where(
      and(
        eq(authorityVersions.issuerId, authority),
        eq(authorityVersions.issuerKeyVersion, keyVersion),
        isNotNull(authorityVersions.revokedAt),
        gt(authorityVersions.endsAt, recent),
      ),
    );
  const revoked = [...(await mine), ...(await below)] as Revoked[];
  const until = new Date(Date.now() + listDays * DAY);
  const number = signer.listNumber + 1;
  const list = revocationList(await openAuthority(ctx, signer), { number, revoked, until });
  await ctx.tx
    .update(authorityVersions)
    .set({ listNumber: number, list: Buffer.from(list), listEndsAt: until })
    .where(and(eq(authorityVersions.authorityId, authority), eq(authorityVersions.version, signer.version)));
}

type Wish = {
  name: string;
  subject: CertificateSubject;
  kind: Kind;
  days: number;
  pathLength: number | null;
  limits: Limits;
};
const wishOf = (row: AuthorityRow): Wish => ({
  name: row.name,
  subject: row.subject,
  kind: row.keyKind as Kind,
  days: row.days,
  pathLength: row.pathLength,
  limits: { permitted: row.permitted, excluded: row.excluded },
});
/** Gives an authority a certificate: from itself, from the one above it, or a request for somebody outside. */
export async function certifyAuthority(
  ctx: Inside,
  row: AuthorityRow,
  { newKey, days }: { newKey: boolean; days?: number | undefined },
): Promise<AuthorityRow> {
  const wish = { ...wishOf(row), ...(days && { days }) };
  const [before] = newKey
    ? []
    : await ctx.tx
        .select()
        .from(authorityVersions)
        .where(eq(authorityVersions.authorityId, row.id))
        .orderBy(desc(authorityVersions.version))
        .limit(1);
  const key = before
    ? (await ctx.project.keys(before.sealed))
        .open(before.sealed, authorityPlace(row.id, before.keyVersion))
        .toString("utf8")
    : (await newPair(wish.kind)).key;
  const [{ last } = { last: 0 }] = await ctx.tx
    .select({ last: sql<number>`coalesce(max(${authorityVersions.keyVersion}), 0)` })
    .from(authorityVersions)
    .where(eq(authorityVersions.authorityId, row.id));
  const keyVersion = before?.keyVersion ?? last + 1;
  const { limits, pathLength } = wish;
  const subject = { ...row.subject, commonName: row.subject.commonName ?? row.name };
  if (row.kind === "outside")
    return addAuthorityVersion(ctx, row, { key, keyVersion, request: writeRequest(key, subject, { authority: true }) });
  if (row.kind === "root") {
    const { certificate } = await Authority.make(subject, wish.kind, wish.days, { key, pathLength, limits });
    return addAuthorityVersion(ctx, row, { key, keyVersion, certificate });
  }
  const [parentRow] = await ctx.tx
    .select()
    .from(certificateAuthorities)
    .where(eq(certificateAuthorities.id, row.parentId!));
  const parent = await readyAuthority(ctx, parentRow!);
  const signer = await parent.open();
  const issuer = { id: parent.row.id, keyVersion: parent.version.keyVersion };
  const certificate = signer.signAuthority({
    name: subject,
    key: createPublicKey(key),
    days: wish.days,
    pathLength,
    limits,
    places: placesOf(ctx.services, issuer.id, issuer.keyVersion),
  });
  const chain = parent.version.certificate + parent.version.chain;
  return addAuthorityVersion(ctx, row, { key, keyVersion, certificate, chain, issuer });
}

/** Everybody who hangs below an authority, itself included. */
export async function familyOf(tx: Transaction, id: string): Promise<string[]> {
  const { rows } = await tx.execute<{ id: string }>(sql`
    with recursive family as (
      select id from certificate_authorities where id = ${id}
      union select a.id from certificate_authorities a join family f on a.parent_id = f.id
    ) select id from family`);
  return rows.map((row) => row.id);
}
export const goodOnes = (tx: Transaction, authorities: string[]) =>
  tx.$count(
    certificateVersions,
    and(
      inArray(certificateVersions.authorityId, authorities),
      isNull(certificateVersions.revokedAt),
      gt(certificateVersions.endsAt, new Date()),
    ),
  );
export type { Reason };
