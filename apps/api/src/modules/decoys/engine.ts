import { type DecoyKind, decoyKinds } from "@hirz/contracts";
import { connections, decoys, decoyUses, environments, inOrganization, type Transaction } from "@hirz/db";
import { type DecoyUse, ProviderError } from "@hirz/providers";
import { decoy } from "@hirz/providers/services";
import { and, eq, inArray, sql } from "drizzle-orm";
import { asSystem } from "../../core/as-system";
import type { Services } from "../../core/context";
import { reasonOf, serviceOf } from "../connections";
import { adminsOf, inform } from "../notices";

export type DecoyRow = typeof decoys.$inferSelect;
export const planted = (id: string) => `decoy:${id}`;

export async function sideOf(
  services: Services,
  tx: Transaction,
  row: Pick<DecoyRow, "connectionId" | "kind" | "settings">,
) {
  const [connection] = await tx.select().from(connections).where(eq(connections.id, row.connectionId));
  const kind = row.kind as DecoyKind;
  const settings = decoyKinds[kind].settings.parse(row.settings);
  return decoy(kind, await serviceOf(services, tx, connection!), settings as never);
}

/**
 * Writes down who tried a decoy. People hear about it once a day for each
 * address, so that a program that tries it a thousand times is one alert.
 */
export async function tried(services: Services, row: DecoyRow, uses: DecoyUse[]) {
  if (!uses.length) return;
  const who = { id: row.id, name: `Decoy: ${row.name}`, action: "decoys.used" };
  const known = await inOrganization(services.app, row.orgId, (tx) =>
    tx
      .select({ use: decoyUses.use })
      .from(decoyUses)
      .where(
        and(
          eq(decoyUses.decoyId, row.id),
          inArray(
            decoyUses.use,
            uses.map(({ id }) => id),
          ),
        ),
      ),
  );
  const fresh = uses.filter(({ id }) => !known.some(({ use }) => use === id));
  if (!fresh.length) return;
  await asSystem(services, row, who, async (ctx) => {
    const { tx } = ctx;
    // Two uses at the same moment stand in line, so only one of them is the first.
    const [now] = await tx.select().from(decoys).where(eq(decoys.id, row.id)).for("update");
    if (!now) return;
    const [environment] = await tx.select().from(environments).where(eq(environments.id, now.environmentId));
    ctx.note({ target: now.name, uses: fresh.length });
    const addresses = new Set<string | null>();
    for (const { id, at, address, client, what } of fresh.sort((a, b) => a.at.getTime() - b.at.getTime())) {
      const { rows } = await tx.execute<{ recent: boolean }>(
        sql`select exists (select from ${decoyUses} where decoy_id = ${row.id} and address is not distinct from ${address}
          and at > ${at.toISOString()}::timestamptz - interval '1 day') as recent`,
      );
      const [saved] = await tx
        .insert(decoyUses)
        .values({
          orgId: row.orgId,
          decoyId: row.id,
          use: id,
          at,
          address: address?.slice(0, 200) ?? null,
          client: client?.slice(0, 300) ?? null,
          what: what?.slice(0, 200) ?? null,
        })
        .onConflictDoNothing()
        .returning();
      if (!saved || rows[0]!.recent || addresses.has(address)) continue;
      addresses.add(address);
      ctx.note({ addresses: [...addresses] });
      const { name: project, slug } = ctx.project.row;
      const where = environment!.slug;
      ctx.emit("decoy.used", {
        ...{ id: now.id, name: now.name, kind: now.kind, environment: where, path: now.path },
        ...{ at: at.toISOString(), address: saved.address, what: saved.what },
      });
      await inform({ tx, jobs: services.jobs }, row, await adminsOf(tx, row.projectId), {
        kind: "decoy-used",
        about: `${row.id}/${id}`,
        data: {
          name: now.name,
          project,
          place: `${project}, ${where}${now.path === "/" ? "" : now.path}`,
          // The same in every language.
          reason: [`${at.toISOString().slice(0, 19).replace("T", " ")} UTC`, address, saved.what]
            .filter(Boolean)
            .join(" · "),
        },
        page: `/projects/${slug}/decoys`,
      });
    }
  });
}

/** Asks the other services whether somebody tried a decoy. */
export async function checkDecoys(services: Services, { id }: { id?: string } = {}) {
  const { system, app } = services;
  const rows = await system
    .select()
    .from(decoys)
    .where(id ? eq(decoys.id, id) : sql`coalesce(${decoys.checkedAt}, '-infinity') < now() - interval '90 seconds'`)
    .orderBy(sql`${decoys.checkedAt} nulls first`)
    .limit(300);
  for (const row of rows) {
    const set = (values: Partial<DecoyRow>) =>
      system
        .update(decoys)
        .set({ checkedAt: new Date(), ...values })
        .where(eq(decoys.id, row.id));
    try {
      // Logs arrive late and not in order, so the last hour is read again.
      const since = new Date(Math.max(row.createdAt.getTime(), (row.seenAt?.getTime() ?? 0) - 3_600_000));
      const side = await inOrganization(app, row.orgId, (tx) => sideOf(services, tx, row));
      const { uses, problem = null } = await side.uses(row.handle, since);
      const real = uses.filter(({ at }) => at >= row.createdAt);
      await tried(services, row, real);
      const last = Math.max(row.seenAt?.getTime() ?? 0, ...real.map(({ at }) => at.getTime()));
      await set({ problem, ...(last && { seenAt: new Date(last) }) });
    } catch (error) {
      if (!(error instanceof ProviderError))
        services.log.error("A decoy could not be checked", { decoy: row.id, error });
      await set({ problem: reasonOf(error).slice(0, 500) });
    }
  }
}
