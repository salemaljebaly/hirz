import { contract, type PlanName, plans } from "@hirz/contracts";
import { accounts, invoices, usageDays } from "@hirz/db";
import { and, asc, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import type { Context } from "../../core/context";
import { done, Refusal } from "../../core/errors";
import type { Api } from "../../core/server";
import { addInvoice, collect, type InvoiceRow, monthsAfter, numberOf, paymentService, priceOf } from "./engine";
import { accountOf, sells, sizeOf, usedBy } from "./size";

export const showInvoice = (row: InvoiceRow) => ({
  id: row.id,
  number: numberOf(row),
  kind: row.kind,
  plan: row.plan as PlanName,
  cents: row.cents,
  state: row.state,
  problem: row.problem,
  receipt: row.receipt,
  from: row.from.toISOString(),
  until: row.until.toISOString(),
  paidAt: row.paidAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
});
/** Stripe takes no smaller sum. */
const smallest = 50;

export function billingModule(api: Api) {
  const { system } = api.services;
  const waiting = async (orgId: string) => {
    const [row] = await system
      .select()
      .from(invoices)
      .where(and(eq(invoices.orgId, orgId), inArray(invoices.state, ["open", "unknown", "failed"])))
      .orderBy(desc(invoices.id))
      .limit(1);
    return row;
  };
  /** The account to pay for. What a sub-organisation uses belongs to its parent. */
  async function own({ org }: Context) {
    if (org.parentId)
      throw new Refusal("not_allowed", "The parent organisation pays for this one. Change the plan there.");
    await system.insert(accounts).values({ orgId: org.id }).onConflictDoNothing();
    return (await accountOf(system, org))!;
  }
  const customerOf = async (ctx: Context) => {
    const account = await own(ctx);
    if (account.customer) return account.customer;
    const { id } = await paymentService(ctx.services).customer(ctx.org.id, ctx.org.name);
    await system.update(accounts).set({ customer: id }).where(eq(accounts.orgId, ctx.org.id));
    return id;
  };
  /** Pays while the person waits, as far as the answer comes. Otherwise the worker finds out. */
  const payNow = (ctx: Context, id: string | undefined) =>
    id &&
    ctx.after(() =>
      collect(ctx.services, { id }).catch((error) =>
        ctx.services.log.error("A payment failed", { invoice: id, error }),
      ),
    );

  api.group("billing", contract.billing, {
    get: async (ctx) => {
      const account = await accountOf(system, ctx.org);
      const [used, days] = await Promise.all([
        usedBy(system, ctx.org),
        ctx.tx
          .select({ day: usageDays.day, requests: usageDays.requests })
          .from(usageDays)
          .where(gte(usageDays.day, sql`(now() at time zone 'utc')::date - 29`))
          .orderBy(asc(usageDays.day)),
      ]);
      const plan = sells(ctx.services) ? ((account?.plan ?? "free") as PlanName) : null;
      const open = ctx.org.parentId ? undefined : await waiting(ctx.org.id);
      return {
        plan,
        cents: plan && priceOf(account, plan),
        contact: ctx.services.settings.HIRZ_CONTACT ?? null,
        parent: !!ctx.org.parentId,
        next: (account?.nextPlan ?? null) as PlanName | null,
        until: account?.periodEnd?.toISOString() ?? null,
        size: sizeOf(ctx.services, account),
        used,
        days,
        card: ctx.org.parentId ? null : (account?.card ?? null),
        waiting: open ? showInvoice(open) : null,
      };
    },
    choose: async (ctx, { body }) => {
      paymentService(ctx.services);
      const before = await own(ctx);
      const to = body.plan;
      ctx.note({ from: before.plan, to });
      const invoice = await system.transaction(async (tx) => {
        const [account] = await tx.select().from(accounts).where(eq(accounts.orgId, ctx.org.id)).for("update");
        if (!account || (account.plan === to && !account.nextPlan)) return;
        const busy = await tx.$count(
          invoices,
          and(eq(invoices.orgId, ctx.org.id), inArray(invoices.state, ["open", "unknown", "failed"])),
        );
        if (busy && to !== "free")
          throw new Refusal("in_use", "A payment is still open. Wait until it is through, then choose again.");
        const [now, then] = [priceOf(account, account.plan as PlanName), plans[to].cents];
        const running = account.startedAt && account.periodEnd && account.periodEnd > new Date();
        if (account.plan === to || (running && then < now)) {
          // What was paid for stays until its end. Choosing the same plan again takes a change back.
          await tx
            .update(accounts)
            .set({ nextPlan: account.plan === to ? null : to })
            .where(eq(accounts.orgId, account.orgId));
          return;
        }
        if (!then) {
          const free = { plan: to, nextPlan: null, cents: null, startedAt: null, periodEnd: null };
          await tx.update(accounts).set(free).where(eq(accounts.orgId, account.orgId));
          return;
        }
        if (!account.method) throw new Refusal("payment_needed", "Enter a card first.", { card: true });
        const from = new Date();
        if (!running)
          return addInvoice(tx, account.orgId, {
            kind: "start",
            plan: to,
            cents: then,
            from,
            until: monthsAfter(from, 1),
          });
        const until = account.periodEnd!;
        const length = until.getTime() - monthsAfter(until, -1).getTime();
        const cents = Math.round(((then - now) * (until.getTime() - from.getTime())) / length);
        if (cents >= smallest) return addInvoice(tx, account.orgId, { kind: "change", plan: to, cents, from, until });
        await tx
          .update(accounts)
          .set({ plan: to, nextPlan: null, cents: null })
          .where(eq(accounts.orgId, account.orgId));
      });
      payNow(ctx, invoice);
      return done;
    },
    card: async (ctx) => {
      const page = `${ctx.services.settings.HIRZ_URL}/settings?view=plan`;
      return paymentService(ctx.services).cardPage(await customerOf(ctx), {
        // Stripe writes the name of the session there.
        done: `${page}&card={CHECKOUT_SESSION_ID}`,
        back: page,
      });
    },
    saveCard: async (ctx, { body }) => {
      const found = await paymentService(ctx.services).card(body.session, await customerOf(ctx));
      if (!found) throw new Refusal("invalid_request", "No card was entered there.");
      const { method, ...card } = found;
      await system.update(accounts).set({ method, card }).where(eq(accounts.orgId, ctx.org.id));
      ctx.note({ brand: card.brand, last4: card.last4 });
      // What did not work with the old card is tried with the new one now.
      const [failed] = await system
        .update(invoices)
        .set({ nextTryAt: new Date() })
        .where(and(eq(invoices.orgId, ctx.org.id), eq(invoices.state, "failed")))
        .returning({ id: invoices.id });
      payNow(ctx, failed?.id);
      return done;
    },
    invoices: async (ctx, { query }) => {
      const rows = await ctx.tx
        .select()
        .from(invoices)
        .where(query.after ? lt(invoices.id, query.after) : undefined)
        .orderBy(desc(invoices.id))
        .limit(query.limit + 1);
      const items = rows.slice(0, query.limit);
      return { items: items.map(showInvoice), next: rows.length > query.limit ? items.at(-1)!.id : null };
    },
  });
}
