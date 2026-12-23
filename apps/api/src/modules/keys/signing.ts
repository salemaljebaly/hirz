import { X509Certificate } from "node:crypto";
import { type Subject, writeRequest } from "@hirz/certificates";
import { type AnswerInput, canSign, type contract, type KeyKind } from "@hirz/contracts";
import { materialText } from "@hirz/crypto";
import { certificates, certificateVersions, kmsKeys, kmsVersions, requests, signingPermits } from "@hirz/db";
import type { ProjectAction } from "@hirz/permissions";
import { and, asc, desc, eq, gt, isNotNull, isNull, lt, sql } from "drizzle-orm";
import type { Context } from "../../core/context";
import { notFound, Refusal } from "../../core/errors";
import { opened } from "../approvals";
import { algorithmOf, type KeyRow, openMaterial } from "./engine";

const HOUR = 3_600_000;
/** What is asked for, and what those who decide read. */
export type AskedSigning = { key: string; signatures: number; hours: number };
type StoredSigning = AskedSigning & { id: string };
export const placeOf = (name: string) => ({ environment: "", path: "", name, tags: [] });

/** Uses up one signature of a yes. Without one, nothing is signed with a key that needs it. */
export async function takePermit(ctx: Context, row: KeyRow) {
  if (!row.approval.length) return;
  const { kind, id } = ctx.actor.principal;
  const [permit] = await ctx.tx
    .update(signingPermits)
    .set({ used: sql`${signingPermits.used} + 1` })
    .where(
      eq(
        signingPermits.id,
        ctx.tx
          .select({ id: signingPermits.id })
          .from(signingPermits)
          .where(and(open(row.id), eq(signingPermits.principalKind, kind), eq(signingPermits.principalId, id)))
          .orderBy(asc(signingPermits.endsAt))
          .limit(1)
          .for("update"),
      ),
    )
    .returning();
  if (!permit)
    throw new Refusal(
      "approval_needed",
      `Somebody has to say yes before the key ${row.name} signs. Ask with \`hirz sign ask ${row.name} --reason "…"\`.`,
      { key: row.name },
    );
  ctx.note({ permit: permit.id, for: permit.reason, left: permit.signatures - permit.used });
}
const open = (key: string) =>
  and(
    eq(signingPermits.keyId, key),
    gt(signingPermits.endsAt, sql`now()`),
    lt(signingPermits.used, signingPermits.signatures),
  );

export async function askToSign(
  ctx: Context,
  row: KeyRow,
  { reason, signatures, hours }: { reason: string; signatures: number; hours: number },
) {
  if (!row.approval.length)
    throw new Refusal("conflict", `Nobody has to say yes for the key ${row.name}. Sign with it right away.`);
  const { kind, id: requester } = ctx.actor.principal;
  const signing: AskedSigning = { key: row.name, signatures, hours };
  const id = Bun.randomUUIDv7();
  const stored: StoredSigning = { ...signing, id: row.id };
  await ctx.tx.insert(requests).values({
    id,
    orgId: ctx.org.id,
    projectId: ctx.project.row.id,
    kind: "signing",
    steps: row.approval,
    requesterKind: kind,
    requesterId: requester,
    requesterName: ctx.actor.name,
    reason,
    content: (await ctx.project.keys()).seal(JSON.stringify(stored), { request: id }),
    summary: { environment: "", signing },
    expiresAt: new Date(Date.now() + 7 * 24 * HOUR),
  });
  await opened(ctx, id);
  ctx.note({ request: id, signatures, hours });
  return { request: id };
}
/** Everybody said yes. The clock starts now, and not when somebody asked. */
export async function permitSigning(
  ctx: Context,
  request: typeof requests.$inferSelect,
  stored: StoredSigning,
  need: (action: ProjectAction, name: string) => void,
) {
  const [key] = await ctx.tx.select().from(kmsKeys).where(eq(kmsKeys.id, stored.id));
  if (!key || key.removeAt) throw new Refusal("conflict", `The key ${stored.key} is gone.`);
  need("keys.sign", key.name);
  await ctx.tx.insert(signingPermits).values({
    orgId: ctx.org.id,
    keyId: key.id,
    requestId: request.id,
    principalKind: request.requesterKind as "user",
    principalId: request.requesterId,
    principalName: request.requesterName,
    reason: request.reason,
    signatures: stored.signatures,
    endsAt: new Date(Date.now() + stored.hours * HOUR),
  });
}
export type { StoredSigning };

export async function permitsOf(ctx: Context, row: KeyRow) {
  const rows = await ctx.tx.select().from(signingPermits).where(open(row.id)).orderBy(asc(signingPermits.endsAt));
  return {
    items: rows.map(({ id, principalName, reason, signatures, used, endsAt, requestId }) => ({
      ...{ id, who: principalName, reason, signatures, used },
      endsAt: endsAt.toISOString(),
      request: requestId,
    })),
  };
}
export async function endPermit(ctx: Context, row: KeyRow, permit: string) {
  const [gone] = await ctx.tx
    .delete(signingPermits)
    .where(and(eq(signingPermits.keyId, row.id), sql`${signingPermits.id}::text = ${permit}`))
    .returning();
  if (!gone) throw notFound("This permit");
  ctx.note({ who: gone.principalName });
}

/** Asks for a certificate with a key that stays here. Only we choose what is signed, so nobody has to say yes to it. */
export async function requestWith(
  ctx: Pick<Context, "tx" | "project">,
  id: string,
  subject: Subject,
  names: string[],
): Promise<{ version: number; request: string }> {
  const [found] = await ctx.tx
    .select({ row: kmsKeys, version: kmsVersions })
    .from(kmsKeys)
    .innerJoin(kmsVersions, and(eq(kmsVersions.keyId, kmsKeys.id), eq(kmsVersions.version, kmsKeys.version)))
    .where(and(eq(kmsKeys.id, id), eq(kmsKeys.projectId, ctx.project.row.id)));
  if (!found) throw notFound("The key");
  const { row, version } = found;
  if (row.removeAt || row.state === "off") throw new Refusal("conflict", `The key ${row.name} is turned off.`);
  if (!canSign("certificate", row.kind as KeyKind))
    throw new Refusal(
      "invalid_request",
      `The key ${row.name} can have no certificate. Take ECDSA P-256 or P-384, Ed25519, or RSA PKCS #1.`,
    );
  const pem = materialText(algorithmOf(row.kind), await openMaterial(ctx, row, version));
  return { version: version.version, request: writeRequest(pem, subject, { names }) };
}
export async function keyNamed(ctx: Pick<Context, "tx" | "project">, name: string) {
  const [row] = await ctx.tx
    .select({ id: kmsKeys.id, name: kmsKeys.name })
    .from(kmsKeys)
    .where(
      and(eq(kmsKeys.projectId, ctx.project.row.id), sql`(${kmsKeys.name} = ${name} or ${kmsKeys.id}::text = ${name})`),
    )
    .orderBy(desc(sql`${kmsKeys.id}::text = ${name}`))
    .limit(1);
  if (!row) throw notFound("The key");
  return row;
}
/** The key of this project that a certificate was made for, when it is one of those that stay here. */
export async function keyFor(ctx: Pick<Context, "tx" | "project">, certificate: string) {
  const publicKey = new X509Certificate(certificate).publicKey.export({ format: "der", type: "spki" }) as Buffer;
  const [found] = await ctx.tx
    .select({ id: kmsKeys.id, version: kmsVersions.version })
    .from(kmsVersions)
    .innerJoin(kmsKeys, eq(kmsKeys.id, kmsVersions.keyId))
    .where(and(eq(kmsKeys.projectId, ctx.project.row.id), eq(kmsVersions.publicKey, publicKey)))
    .limit(1);
  return found;
}

/** Every key that signs, with the certificate that a program shows for it. */
export async function signersOf(ctx: Context): Promise<AnswerInput<typeof contract.keys.signers>> {
  const rows = await ctx.tx
    .select({
      key: kmsKeys,
      version: kmsVersions,
      certificate: certificateVersions.certificate,
      chain: certificateVersions.chain,
    })
    .from(kmsVersions)
    .innerJoin(kmsKeys, eq(kmsKeys.id, kmsVersions.keyId))
    .leftJoin(certificates, and(eq(certificates.kmsKeyId, kmsKeys.id), eq(certificates.state, "on")))
    .leftJoin(
      certificateVersions,
      and(
        eq(certificateVersions.certificateId, certificates.id),
        eq(certificateVersions.version, certificates.version),
        eq(certificateVersions.kmsVersion, kmsVersions.version),
        gt(certificateVersions.endsAt, sql`now()`),
      ),
    )
    .where(
      and(
        eq(kmsKeys.projectId, ctx.project.row.id),
        eq(kmsKeys.state, "on"),
        eq(kmsVersions.state, "on"),
        isNull(kmsKeys.removeAt),
        isNotNull(kmsVersions.publicKey),
      ),
    )
    .orderBy(
      asc(kmsKeys.name),
      // One for signing software first, then the one that is good for longest, then the newest key.
      desc(sql`${certificateVersions.certificate} is not null`),
      desc(sql`coalesce('code' = any(${certificates.usages}), false)`),
      desc(certificateVersions.endsAt),
      desc(kmsVersions.version),
    );
  const seen = new Set<string>();
  const items = rows.flatMap(({ key, version, certificate, chain }) => {
    if (seen.has(key.id) || algorithmOf(key.kind).use !== "sign") return [];
    seen.add(key.id);
    if (!ctx.project.can("keys.read", placeOf(key.name))) return [];
    return {
      ...{ id: key.id, name: key.name, kind: key.kind as KeyKind, version: version.version },
      publicKey: version.publicKey!.toString("base64"),
      ...{ certificate, chain: chain ?? "", needsApproval: key.approval.length > 0 },
      createdAt: version.createdAt.toISOString(),
    };
  });
  return { items };
}
