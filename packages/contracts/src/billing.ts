import { z } from "zod";
import { planNames, sizes } from "./plans";
import { done, get, id, page, paging, post, put, when } from "./route";

const plan = z.enum(planNames);
const cents = z.number().int().min(0);
export const PlanSizes = z.object(
  Object.fromEntries(sizes.map((size) => [size, z.number().int().min(0).nullable()])) as Record<
    (typeof sizes)[number],
    z.ZodNullable<z.ZodNumber>
  >,
);
export const invoiceStates = ["open", "unknown", "failed", "paid", "void"] as const;
export const Invoice = z.object({
  id,
  number: z.string(),
  kind: z.enum(["start", "change", "period"]),
  plan,
  cents,
  /** `unknown` means that the answer of the payment service was lost. It is looked up, not paid again. */
  state: z.enum(invoiceStates),
  problem: z.string().nullable(),
  receipt: z.string().nullable(),
  from: when,
  until: when,
  paidAt: when.nullable(),
  createdAt: when,
});

export const billing = {
  get: get("/v1/billing", {
    summary: "The plan, what is used of it, and the card",
    access: "billing.manage",
    quiet: true,
    agent: "read",
    response: z.object({
      /** Nothing on a server that sells no plans. */
      plan: plan.nullable(),
      cents: cents.nullable(),
      /** Where to write about a plan that is agreed on. */
      contact: z.email().nullable(),
      /** The parent organisation has the plan and pays for this one. */
      parent: z.boolean(),
      /** The plan after this period, when it changes. */
      next: plan.nullable(),
      until: when.nullable(),
      size: PlanSizes,
      used: z.object({ people: z.number(), projects: z.number(), secrets: z.number(), requests: z.number() }),
      days: z.array(z.object({ day: z.string(), requests: z.number() })),
      card: z.object({ brand: z.string(), last4: z.string(), month: z.number(), year: z.number() }).nullable(),
      /** A payment that is on its way or did not work. */
      waiting: Invoice.nullable(),
    }),
  }),
  choose: put("/v1/billing/plan", {
    summary: "Choose a plan",
    access: "billing.manage",
    agent: "never",
    body: z.object({ plan: plan.exclude(["own"]) }),
    response: done,
  }),
  card: post("/v1/billing/card", {
    summary: "Where to enter a card. The payment service asks for it, not this server",
    access: "billing.manage",
    agent: "never",
    response: z.object({ url: z.url() }),
  }),
  saveCard: post("/v1/billing/card/done", {
    summary: "Take over the card that was entered at the payment service",
    access: "billing.manage",
    agent: "never",
    body: z.object({ session: z.string().regex(/^[\w-]{1,200}$/) }),
    response: done,
  }),
  invoices: get("/v1/billing/invoices", {
    summary: "Invoices",
    access: "billing.manage",
    agent: "read",
    quiet: true,
    query: paging,
    response: page(Invoice),
  }),
};
