import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, id, time } from "./columns";
import { organizations } from "./organizations";

export type Card = { brand: string; last4: string; month: number; year: number };
/** What an organisation pays for. Its sub-organisations use the same one. Only the system role writes here. */
export const accounts = pgTable(
  "accounts",
  {
    orgId: uuid()
      .primaryKey()
      .references(() => organizations.id, { onDelete: "cascade" }),
    plan: text().notNull().default("free"),
    nextPlan: text(),
    /** What was agreed with this customer, instead of what the plan says. */
    cents: integer(),
    size: jsonb().$type<Record<string, number | null>>().notNull().default({}),
    /** Names at the payment service. A card itself never comes here. */
    customer: text(),
    method: text(),
    card: jsonb().$type<Card>(),
    startedAt: time(),
    periodEnd: time(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.periodEnd), check("accounts_period", sql`(${t.startedAt} is null) = (${t.periodEnd} is null)`)],
);

export type InvoiceState = "open" | "unknown" | "failed" | "paid" | "void";
/** One sum that is asked for once. It stays when the organisation is gone. */
export const invoices = pgTable(
  "invoices",
  {
    id: id(),
    orgId: uuid().references(() => organizations.id, { onDelete: "set null" }),
    orgName: text().notNull(),
    number: integer().notNull().generatedAlwaysAsIdentity(),
    kind: text().$type<"start" | "change" | "period">().notNull(),
    plan: text().notNull(),
    cents: integer().notNull(),
    from: time().notNull(),
    until: time().notNull(),
    state: text().$type<InvoiceState>().notNull().default("open"),
    /** The payment at the payment service: one for each invoice, whatever happens. It can succeed only once. */
    charge: text(),
    /** When it was asked for the first time. From then on it is looked for before it is asked for again. */
    askedAt: time(),
    attempts: integer().notNull().default(0),
    lost: integer().notNull().default(0),
    problem: text(),
    receipt: text(),
    nextTryAt: time(),
    busyUntil: time(),
    paidAt: time(),
    createdAt: createdAt(),
  },
  (t) => [
    index().on(t.orgId, t.id),
    index().on(t.nextTryAt).where(sql`state in ('open', 'unknown', 'failed')`),
    uniqueIndex("invoices_charge").on(t.charge),
    uniqueIndex("invoices_period_once").on(t.orgId, t.from).where(sql`kind = 'period'`),
    uniqueIndex("invoices_one_change")
      .on(t.orgId)
      .where(sql`kind <> 'period' and state in ('open', 'unknown', 'failed')`),
    check("invoices_state", sql`${t.state} in ('open','unknown','failed','paid','void')`),
    check("invoices_paid", sql`(${t.state} = 'paid') = (${t.paidAt} is not null)`),
    check("invoices_cents", sql`${t.cents} > 0`),
  ],
);

/** Requests of an organisation by day. */
export const usageDays = pgTable(
  "usage_days",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    day: date().notNull(),
    requests: bigint({ mode: "number" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.day] })],
);
