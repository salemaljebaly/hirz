import { type PlanName, plans } from "@hirz/contracts";
import { accounts, type InvoiceState, invoices, organizations, type Transaction } from "@hirz/db";
import { type Charge, ProviderError, stripe } from "@hirz/providers";
import { and, eq, inArray, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import type { Services } from "../../core/context";
import { Refusal } from "../../core/errors";
import { inform, ownersOf } from "../notices";
import { type Account, accountOf, sizeOf } from "./size";

export type InvoiceRow = typeof invoices.$inferSelect;
const day = 86_400_000;
/** Days after a renewal on which the card is tried again, and the day on which the plan ends. */
const again = [3, 5, 7];
const patience = 14;
const unsettled: InvoiceState[] = ["open", "unknown", "failed"];

export const paymentService = ({ settings, send }: Pick<Services, "settings" | "send">) => {
  if (!settings.STRIPE_SECRET_KEY) throw new Refusal("not_found", "This server sells no plans.");
  return stripe(settings.STRIPE_SECRET_KEY, send);
};
export const priceOf = (account: Pick<Account, "cents"> | undefined, plan: PlanName) =>
  account?.cents ?? plans[plan].cents ?? 0;

/** The same day of a later month, or its last day when it has no such day. Counted from the start, so nothing drifts. */
export function monthsAfter(start: Date, months: number) {
  const date = new Date(start);
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(start.getUTCDate(), last));
  return date;
}
/** The period in which this moment is. */
export function periodAt(start: Date, now: Date) {
  let n = 1;
  while (monthsAfter(start, n) <= now) n++;
  return { from: monthsAfter(start, n - 1), until: monthsAfter(start, n) };
}

/** Every minute: periods that ended, and payments that are waiting for something. */
export async function billingDue(services: Services) {
  if (!services.settings.STRIPE_SECRET_KEY) return;
  const { system, jobs } = services;
  const ended = await system
    .select({ id: accounts.orgId })
    .from(accounts)
    .innerJoin(organizations, eq(organizations.id, accounts.orgId))
    // Nobody pays for a time in which nobody gets in.
    .where(and(lte(accounts.periodEnd, sql`now()`), eq(organizations.state, "open")))
    .limit(1000);
  for (const { id } of ended) await renew(services, id);
  const due = await system
    .select({ id: invoices.id })
    .from(invoices)
    .where(and(inArray(invoices.state, unsettled), lte(invoices.nextTryAt, sql`now()`)))
    .limit(1000);
  for (const { id } of due) await jobs.send(system, "billing.collect", { id });
  await tellAboutUse(services);
}

/** Once a month: the owners hear that they use more than their plan has. Nothing stops because of it. */
export async function tellAboutUse(services: Services) {
  const { system, jobs } = services;
  const { rows } = await system.execute<{ id: string; parentId: null; name: string; n: number; month: string }>(sql`
    select p.id, null as "parentId", p.name, sum(u.requests)::float8 as n, to_char(now() at time zone 'utc', 'YYYY-MM') as month
    from usage_days u join organizations o on o.id = u.org_id join organizations p on p.id = coalesce(o.parent_id, o.id)
    where u.day >= date_trunc('month', now() at time zone 'utc') group by p.id, p.name`);
  for (const { month, n, name, ...place } of rows) {
    const max = sizeOf(services, await accountOf(system, place)).requests;
    if (max === null || n <= max) continue;
    await inform({ tx: system, jobs }, { orgId: place.id, projectId: null }, await ownersOf(system, place.id), {
      kind: "requests-over",
      about: `${place.id}/${month}`,
      data: { place: name, max: String(max) },
      page: "/settings?view=plan",
    });
  }
}

export async function renew({ system }: Pick<Services, "system">, orgId: string, now = new Date()) {
  await system.transaction(async (tx) => {
    const [account] = await tx.select().from(accounts).where(eq(accounts.orgId, orgId)).for("update");
    if (!account?.startedAt || !account.periodEnd || account.periodEnd > now) return;
    const plan = (account.nextPlan ?? account.plan) as PlanName;
    const cents = priceOf(account.nextPlan ? { cents: null } : account, plan);
    if (!cents) {
      await tx
        .update(accounts)
        .set({ plan, nextPlan: null, startedAt: null, periodEnd: null, ...(account.nextPlan && { cents: null }) })
        .where(eq(accounts.orgId, orgId));
      return;
    }
    // After a long pause the time in between is not asked for.
    const period = periodAt(account.startedAt, now);
    await addInvoice(tx, orgId, { kind: "period", plan, cents, ...period });
    await tx
      .update(accounts)
      .set({ plan, nextPlan: null, periodEnd: period.until, ...(account.nextPlan && { cents: null }) })
      .where(eq(accounts.orgId, orgId));
  });
}
export async function addInvoice(
  tx: Transaction,
  orgId: string,
  sum: Pick<InvoiceRow, "kind" | "cents" | "from" | "until"> & { plan: PlanName },
) {
  const [org] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, orgId));
  const [row] = await tx
    .insert(invoices)
    .values({ orgId, orgName: org!.name, nextTryAt: new Date(), ...sum })
    .onConflictDoNothing()
    .returning({ id: invoices.id });
  return row?.id;
}

export const numberOf = (row: Pick<InvoiceRow, "number" | "createdAt">) =>
  `${row.createdAt.getUTCFullYear()}-${String(row.number).padStart(6, "0")}`;

type Next = Partial<typeof invoices.$inferInsert> & { state: InvoiceState };
/**
 * One step of one invoice. An invoice has one payment at the payment service,
 * and a payment succeeds once. So when an answer is lost, the payment is
 * looked up, and asked for again only if it did not go through.
 */
export async function collect(services: Services, { id }: { id: string }) {
  const { system, log } = services;
  const [row] = await system
    .update(invoices)
    .set({ busyUntil: sql`now() + interval '3 minutes'` })
    .where(
      and(
        eq(invoices.id, id),
        inArray(invoices.state, unsettled),
        lte(invoices.nextTryAt, sql`now()`),
        or(isNull(invoices.busyUntil), lt(invoices.busyUntil, sql`now()`)),
      ),
    )
    .returning();
  if (!row) return;
  const save = (next: Partial<typeof invoices.$inferInsert>) =>
    system.update(invoices).set(next).where(eq(invoices.id, id));
  const account = row.orgId
    ? (await system.select().from(accounts).where(eq(accounts.orgId, row.orgId)))[0]
    : undefined;
  try {
    const next = await step(services, row, account, save);
    await settle(services, row, next);
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    if (error.status === 402) return settle(services, row, { state: "failed", problem: error.code });
    // Unknown is not failed: the money may have moved. The next step begins with looking.
    const wait = Math.min(3600, 20 * 2 ** Math.min(row.lost, 8));
    if (!error.mayPass) log.error("The payment service refuses us", { invoice: id, code: error.code });
    await save({
      state: row.state === "failed" && !error.unknown ? "failed" : "unknown",
      lost: row.lost + 1,
      nextTryAt: new Date(Date.now() + wait * 1000),
      busyUntil: null,
    });
  }
}

async function step(
  services: Services,
  row: InvoiceRow,
  account: Account | undefined,
  save: (next: Partial<typeof invoices.$inferInsert>) => Promise<unknown>,
): Promise<Next> {
  const pay = paymentService(services);
  let charge: Charge | undefined;
  if (row.charge) charge = await pay.look(row.charge);
  else if (row.askedAt && account?.customer) charge = await pay.find(row.id, account.customer);
  if (charge?.status === "succeeded") return paid(charge);
  if (charge?.status === "processing" || charge?.status === "requires_capture")
    return { state: "unknown", charge: charge.id, nextTryAt: new Date(Date.now() + 60_000) };
  const old = Date.now() - row.createdAt.getTime() > patience * day;
  if (!row.orgId || old || charge?.status === "canceled") {
    if (charge && charge.status !== "canceled") await pay.cancel(charge.id);
    return { state: "void", problem: row.problem ?? "not_paid" };
  }
  if (!account?.customer || !account.method) return { state: "failed", problem: "no_card" };
  if (!charge) {
    // Written down before it is asked for: whatever happens now, the next step looks for it first.
    await save({ askedAt: row.askedAt ?? new Date(), state: "unknown" });
    const { customer } = account;
    charge = await pay.charge({ invoice: row.id, number: numberOf(row), cents: row.cents, customer });
  }
  // After a lost answer the same try is sent again under the same key, and gives the answer that was lost.
  const attempts = row.state === "unknown" ? Math.max(1, row.attempts) : row.attempts + 1;
  await save({ charge: charge.id, state: "unknown", attempts });
  const answer = await pay.confirm(charge.id, account.method, `${row.id}-${attempts}-${account.method}`);
  if (answer.status === "succeeded") return paid(answer);
  if (answer.status === "processing") return { state: "unknown", nextTryAt: new Date(Date.now() + 60_000) };
  return {
    state: "failed",
    problem: answer.status === "requires_action" ? "authentication_required" : problemOf(answer),
  };
}
const problemOf = ({ last_payment_error: error }: Charge) => error?.decline_code ?? error?.code ?? "refused";
const paid = (charge: Charge): Next => ({
  state: "paid",
  charge: charge.id,
  paidAt: new Date(),
  receipt: charge.latest_charge?.receipt_url ?? null,
  problem: null,
});

/** Writes down how it ended, together with what follows from it. */
async function settle(services: Services, row: InvoiceRow, next: Next) {
  const { system, jobs } = services;
  await system.transaction(async (tx) => {
    const [now] = await tx.select().from(invoices).where(eq(invoices.id, row.id)).for("update");
    if (!now || !unsettled.includes(now.state)) return;
    const { orgId } = row;
    const [account] = orgId ? await tx.select().from(accounts).where(eq(accounts.orgId, orgId)).for("update") : [];
    const tell = async (kind: "payment-failed" | "plan-ended", about: string) =>
      orgId &&
      inform({ tx, jobs }, { orgId, projectId: null }, await ownersOf(tx, orgId), {
        kind,
        about,
        data: { plan: row.plan, place: row.orgName },
        page: "/settings?view=plan",
      });
    const change: Next = { nextTryAt: null, busyUntil: null, ...(next.state !== "unknown" && { lost: 0 }), ...next };
    if (next.state === "paid" && account && row.kind !== "period")
      await tx
        .update(accounts)
        .set({
          plan: row.plan,
          nextPlan: null,
          cents: null,
          ...(row.kind === "start" && { startedAt: row.from, periodEnd: row.until }),
        })
        .where(eq(accounts.orgId, account.orgId));
    if (next.state === "failed") {
      // Somebody is waiting for the answer. The plan stays as it is, and they can try with another card.
      if (row.kind !== "period") Object.assign(change, { state: "void" });
      else {
        const after = (n: number) => new Date(row.createdAt.getTime() + n * day);
        const later = again.map(after).find((date) => date.getTime() > Date.now()) ?? after(patience);
        change.nextTryAt = later;
        await tell("payment-failed", `${row.id}/${now.attempts}`);
      }
    }
    if (change.state === "void" && row.kind === "period" && account) {
      await tx
        .update(accounts)
        .set({ plan: "free", nextPlan: null, cents: null, startedAt: null, periodEnd: null })
        .where(and(eq(accounts.orgId, account.orgId), ne(accounts.plan, "free")));
      await tell("plan-ended", row.id);
    }
    await tx.update(invoices).set(change).where(eq(invoices.id, row.id));
  });
}
