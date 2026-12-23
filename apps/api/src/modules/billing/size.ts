import { type PlanName, type PlanSize, plans, type Size, sizes } from "@hirz/contracts";
import { accounts, organizations, type Queries, type Transaction } from "@hirz/db";
import { eq, sql } from "drizzle-orm";
import type { Organization, Services } from "../../core/context";
import { Refusal } from "../../core/errors";

type Place = Pick<Organization, "id" | "parentId">;
export type Account = typeof accounts.$inferSelect;
/** A sub-organisation lives from what its parent pays for. */
export const payer = ({ id, parentId }: Place) => parentId ?? id;
export const sells = ({ settings }: Pick<Services, "settings">) => !!settings.STRIPE_SECRET_KEY;

export async function accountOf(system: Queries, place: Place): Promise<Account | undefined> {
  const [row] = await system
    .select()
    .from(accounts)
    .where(eq(accounts.orgId, payer(place)));
  return row;
}
const endless: PlanSize = { people: null, projects: null, secrets: null, requests: null };
/** What was agreed with this customer goes before what the plan says. A server that sells nothing has no limits. */
export function sizeOf(services: Pick<Services, "settings">, account: Account | undefined): PlanSize {
  const base = sells(services) ? plans[(account?.plan ?? "free") as PlanName].size : endless;
  return { ...base, ...account?.size };
}

const family = (place: Place) => sql`(select id from organizations where ${payer(place)} in (id, parent_id))`;
const counts = {
  people: (place: Place) =>
    sql`select count(distinct user_id)::int as n from members where org_id in ${family(place)} and suspended_at is null`,
  projects: (place: Place) =>
    sql`select count(*)::int as n from projects where org_id in ${family(place)} and deleted_at is null`,
  secrets: (place: Place) =>
    sql`select count(*)::int as n from secrets where org_id in ${family(place)} and deleted_at is null`,
  requests: (place: Place) => sql`select coalesce(sum(requests), 0)::int as n from usage_days
    where org_id in ${family(place)} and day >= date_trunc('month', now() at time zone 'utc')`,
} satisfies Record<Size, (place: Place) => ReturnType<typeof sql>>;
const count = async (db: Queries, what: Size, place: Place) =>
  (await db.execute<{ n: number }>(counts[what](place))).rows[0]!.n;
export async function usedBy(system: Queries, place: Place): Promise<Record<Size, number>> {
  const all = await Promise.all(sizes.map((what) => count(system, what, place)));
  return Object.fromEntries(sizes.map((what, i) => [what, all[i]!])) as Record<Size, number>;
}

/**
 * Refuses to make more of something than the plan has room for. It is asked
 * before something is made and nowhere else: what is there can always be
 * read, changed and deleted.
 */
export async function needRoom(
  services: Pick<Services, "settings" | "system">,
  tx: Transaction,
  place: Place,
  what: Exclude<Size, "requests">,
  more = 1,
) {
  const max = sizeOf(services, await accountOf(services.system, place))[what];
  if (max === null || more <= 0) return;
  // One after the other, so ten at the same time do not all see the last free place.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`size/${what}/${payer(place)}`}, 0))`);
  const used = await count(services.system, what, place);
  if (used + more > max)
    throw new Refusal("limit_reached", `Your plan has room for ${max} ${what}. Choose a bigger one to add more.`, {
      what,
      max,
      used,
    });
}

/** The same for whoever comes in by themselves, through single sign-on or a directory. */
export async function needPlace(services: Pick<Services, "settings" | "system">, tx: Transaction) {
  const [org] = await tx.select().from(organizations);
  if (org) await needRoom(services, tx, org, "people");
}
