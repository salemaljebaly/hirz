import { authorityVersions, certificateAuthorities, certificates } from "@hirz/db";
import { and, eq, lte, type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { asSystem } from "../../core/as-system";
import type { Context, Services } from "../../core/context";
import { Refusal } from "../../core/errors";
import { tellEndings } from "./alerts";
import { certifyAuthority, DAY, listDays, readyAuthority, versionOf, writeList } from "./authorities";
import { eventOf, renew } from "./issue";

const who = { id: "certificates", name: "Certificates" };
const MINUTE = 60_000;
/** Later and later, and never so late that the time runs out in between. */
export function nextTry(failures: number, endsAt: Date | null) {
  const wait = Math.min(5 * MINUTE * 2 ** Math.min(failures, 7), 6 * 60 * MINUTE);
  const left = endsAt ? Math.max(endsAt.getTime() - Date.now(), 0) / 4 : wait;
  return new Date(Date.now() + Math.max(MINUTE, Math.min(wait, left || wait)));
}
const problemOf = (services: Services, error: unknown, about: Record<string, string>) => {
  if (error instanceof Refusal) return error.message;
  services.log.error("A certificate could not be renewed. It is tried again", { ...about, error });
  return "Something went wrong on this server. It is tried again.";
};

async function renewCertificate(services: Services, { id, ...where }: Place) {
  const due = and(eq(certificates.id, id), eq(certificates.state, "on"), lte(certificates.nextTryAt, sql`now()`));
  const held = async ({ tx }: Context) =>
    (await tx.select().from(certificates).where(due).for("update", { skipLocked: true }))[0];
  try {
    await asSystem(services, where, { ...who, action: "certificates.renew" }, async (ctx) => {
      const row = await held(ctx);
      if (row) await renew(ctx, row);
    });
  } catch (error) {
    const problem = problemOf(services, error, { certificate: id });
    await asSystem(services, where, who, async (ctx) => {
      const row = await held(ctx);
      if (!row) return;
      const failures = row.failures + 1;
      await ctx.tx
        .update(certificates)
        .set({ failures, problem, nextTryAt: nextTry(failures, row.endsAt) })
        .where(eq(certificates.id, id));
      // Told once, and not again with every try.
      if (failures === 1) ctx.emit("certificate.failed", { ...eventOf(row), problem });
    });
  }
}

async function renewAuthority(services: Services, { id, ...where }: Place) {
  const due = and(eq(certificateAuthorities.id, id), lte(certificateAuthorities.nextRenewalAt, sql`now()`));
  const held = async ({ tx }: Context) =>
    (await tx.select().from(certificateAuthorities).where(due).for("update", { skipLocked: true }))[0];
  try {
    await asSystem(services, where, { ...who, action: "authorities.renew" }, async (ctx) => {
      const row = await held(ctx);
      if (!row?.parentId) return;
      const [above] = await ctx.tx
        .select()
        .from(certificateAuthorities)
        .where(eq(certificateAuthorities.id, row.parentId));
      const parent = await readyAuthority(ctx, above!);
      const own = await versionOf(ctx.tx, row.id, row.version);
      if (parent.version.endsAt!.getTime() - own!.endsAt!.getTime() < DAY) {
        // Nobody lives longer than who has signed for them.
        const problem = `${above!.name} ends at the same time. Renew that one first, and then this one.`;
        await ctx.tx
          .update(certificateAuthorities)
          .set({ nextRenewalAt: null, problem })
          .where(eq(certificateAuthorities.id, id));
        return;
      }
      const next = await certifyAuthority(ctx, row, { newKey: true });
      ctx.note({ target: row.name, version: next.version });
    });
  } catch (error) {
    const problem = problemOf(services, error, { authority: id });
    await asSystem(services, where, who, async ({ tx }) => {
      await tx
        .update(certificateAuthorities)
        .set({ problem, nextRenewalAt: new Date(Date.now() + 60 * MINUTE) })
        .where(due);
    });
  }
}

type Place = { id: string; orgId: string; projectId: string };
/** What time does to certificates: new ones before the old ones end, and fresh lists of those that were revoked. */
export async function dueCertificates(services: Services) {
  const { system } = services;
  const open = (project: PgColumn): SQL =>
    sql`exists (select from projects p where p.id = ${project} and p.deleted_at is null)`;
  const placeOf = <T extends typeof certificates | typeof certificateAuthorities>(table: T) => ({
    id: table.id,
    orgId: table.orgId,
    projectId: table.projectId,
  });
  const authorities = await system
    .select(placeOf(certificateAuthorities))
    .from(certificateAuthorities)
    .where(and(lte(certificateAuthorities.nextRenewalAt, sql`now()`), open(certificateAuthorities.projectId)))
    .limit(100);
  for (const place of authorities) await renewAuthority(services, place);
  const all = await system
    .select(placeOf(certificates))
    .from(certificates)
    .where(and(eq(certificates.state, "on"), lte(certificates.nextTryAt, sql`now()`), open(certificates.projectId)))
    .orderBy(certificates.nextTryAt)
    .limit(1000);
  for (const place of all) await renewCertificate(services, place);

  // Half of the time that a list is good for is left when the next one comes.
  const soon = new Date(Date.now() + (listDays * DAY) / 2);
  const lists = await system
    .selectDistinct({ ...placeOf(certificateAuthorities), key: authorityVersions.keyVersion })
    .from(authorityVersions)
    .innerJoin(certificateAuthorities, eq(certificateAuthorities.id, authorityVersions.authorityId))
    .where(
      and(
        lte(authorityVersions.listEndsAt, soon),
        // A new certificate for the same key has the list from then on.
        sql`not exists (select from certificate_authority_versions n where n.authority_id = ${authorityVersions.authorityId}
          and n.key_version = ${authorityVersions.keyVersion} and n.version > ${authorityVersions.version} and n.certificate is not null)`,
        sql`${authorityVersions.endsAt} > now()`,
        open(certificateAuthorities.projectId),
      ),
    )
    .limit(500);
  for (const { id, key, ...where } of lists)
    try {
      await asSystem(services, where, who, (ctx) => writeList(ctx, id, key));
    } catch (error) {
      services.log.error("A list of revoked certificates could not be signed. It is tried again", {
        authority: id,
        error,
      });
    }
  // After the renewals, so nobody hears about one that has just gone well.
  await tellEndings(services);
}
