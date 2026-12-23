import { dynamicSecrets, environments, leases } from "@hirz/db";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { Context } from "../../core/context";
import { cutOffLeases } from "../../core/cut-off";
import { notFound, Refusal } from "../../core/errors";
import { patient } from "../connections";
import { hiddenOf, issueLease } from "./engine";

export async function dynamicNamed(ctx: Context, name: string) {
  const [found] = await ctx.tx
    .select({ row: dynamicSecrets, environment: environments.slug })
    .from(dynamicSecrets)
    .innerJoin(environments, eq(environments.id, dynamicSecrets.environmentId))
    .where(and(eq(dynamicSecrets.projectId, ctx.project.row.id), eq(dynamicSecrets.name, name)));
  if (!found) throw notFound(`The dynamic secret ${name}`);
  return found;
}

/** Credentials that were made for one session, by the name of the dynamic secret. */
type Held = Record<string, { lease: string; from: number; until: number; fields: Record<string, string> }>;
/** A session that credentials are made for, and where it keeps them. */
export type Holder = {
  place: Record<string, string>;
  /** When the session ends. No credential is made for longer. */
  until: Date;
  /** Locks the row, so two processes do not make two credentials. */
  read(): Promise<Buffer | null | undefined>;
  keep(sealed: Buffer): Promise<unknown>;
};
export const openHeld = async ({ services, tx, org }: Context, { place, read }: Pick<Holder, "place" | "read">) => {
  const sealed = await read();
  return sealed ? (JSON.parse((await services.keys.openFor(tx, org.id, sealed, place)).toString()) as Held) : {};
};
/** What was made for a session that is over ends now, and not when its own time comes. */
export async function endHeld({ tx, services }: Pick<Context, "tx" | "services">, held: Held) {
  const ids = Object.values(held).map(({ lease }) => lease);
  if (!ids.length) return ids;
  await tx
    .update(leases)
    .set({ expiresAt: sql`now()` })
    .where(and(inArray(leases.id, ids), ne(leases.state, "ended")));
  await cutOffLeases(services, tx);
  return ids;
}
/**
 * Each session has credentials of its own from dynamic secrets. They are kept
 * sealed with it, so every process that serves it uses the same ones, and they
 * end with it.
 */
export async function heldFor(ctx: Context, holder: Holder) {
  const { tx, services, org } = ctx;
  const now = await openHeld(ctx, holder);
  let changed = false;
  const good = async (name: string) => {
    const one = now[name];
    if (!one || Date.now() > one.until - (one.until - one.from) / 3) return;
    const [lease] = await tx.select({ state: leases.state }).from(leases).where(eq(leases.id, one.lease));
    return lease?.state === "active" ? one : undefined;
  };
  return {
    async part(name: string, part: string, reads: string[]) {
      let one = await good(name);
      if (!one) {
        const { row: from, environment } = await dynamicNamed(ctx, name);
        if (!reads.includes(`${environment}${from.path}`))
          throw new Refusal("not_allowed", `${name} is somewhere else now. Somebody has to save this again.`);
        await patient(tx);
        const left = Math.ceil((holder.until.getTime() - Date.now()) / 1000);
        const hidden = await hiddenOf(services, tx, from);
        const made = await issueLease(
          ctx,
          { ...from, environment, hidden },
          Math.min(from.longest, Math.max(60, left)),
        );
        one = {
          ...{ lease: made.row.id, from: Date.now(), until: made.row.expiresAt.getTime() },
          fields: Object.fromEntries(Object.entries(made.fields).map(([key, value]) => [key, String(value)])),
        };
        now[name] = one;
        changed = true;
      }
      const value = one.fields[part];
      if (value === undefined)
        throw new Refusal("not_found", `${name} has no ${part}. It has ${Object.keys(one.fields).join(", ")}.`);
      return value;
    },
    end: () => endHeld(ctx, now),
    async keep() {
      if (changed) await holder.keep(await services.keys.sealFor(tx, org.id, JSON.stringify(now), holder.place));
    },
  };
}
