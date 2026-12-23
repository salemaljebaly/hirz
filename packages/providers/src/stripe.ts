import { bearer, type Fetch, ProviderError, part, rest } from "./http";

/** A payment. It can be confirmed again and again, and succeeds at most once. */
export type Charge = {
  id: string;
  status:
    | "requires_payment_method"
    | "requires_confirmation"
    | "requires_action"
    | "requires_capture"
    | "processing"
    | "succeeded"
    | "canceled";
  metadata: Record<string, string>;
  last_payment_error?: { code?: string; decline_code?: string } | null;
  latest_charge?: { receipt_url?: string | null } | null;
};
type CardAnswer = { id: string; card?: { brand: string; last4: string; exp_month: number; exp_year: number } };
export type SavedCard = { method: string; brand: string; last4: string; month: number; year: number };
const version = "2026-12-16.endive";

/** Stripe reads forms, with brackets for what is inside something else. */
function form(value: Record<string, unknown>, into = new URLSearchParams(), prefix = ""): URLSearchParams {
  for (const [key, item] of Object.entries(value)) {
    const name = prefix ? `${prefix}[${key}]` : key;
    if (item === undefined || item === null) continue;
    if (typeof item === "object") form(item as Record<string, unknown>, into, name);
    else into.append(name, String(item));
  }
  return into;
}

/** The few calls we need. Every one that changes something carries a key, so sending it twice does it once. */
export function stripe(key: string, send: Fetch, base = "https://api.stripe.com") {
  const call = rest("Stripe", base, { ...bearer(key), "stripe-version": version }, send);
  const post = <T>(path: string, body: Record<string, unknown>, once: string) =>
    call<T>("POST", path, form(body), { headers: { "idempotency-key": `hirz-${once}` } });
  const expand = { 0: "latest_charge" };
  return {
    customer: (orgId: string, name: string) =>
      post<{ id: string }>("/v1/customers", { name, metadata: { organization: orgId } }, `customer-${orgId}`),
    /** A page of Stripe where the customer enters a card. */
    cardPage: (customer: string, urls: { done: string; back: string }) =>
      post<{ url: string }>(
        "/v1/checkout/sessions",
        {
          mode: "setup",
          customer,
          currency: "usd",
          allowed_payment_method_types: { 0: "card" },
          success_url: urls.done,
          cancel_url: urls.back,
        },
        `card-${crypto.randomUUID()}`,
      ),
    /** The card that was entered there, if this customer entered it. */
    async card(session: string, customer: string): Promise<SavedCard | undefined> {
      const found = await call<{
        customer: string;
        setup_intent: { status: string; payment_method: CardAnswer } | null;
      }>("GET", `/v1/checkout/sessions/${part(session)}?${form({ expand: { 0: "setup_intent.payment_method" } })}`);
      const { setup_intent: setup } = found;
      if (found.customer !== customer || setup?.status !== "succeeded") return;
      const { id: method, card } = setup.payment_method;
      if (!card) return;
      return { method, brand: card.brand, last4: card.last4, month: card.exp_month, year: card.exp_year };
    },
    /** Makes the payment without taking money, so its name is known and kept before anything can go wrong. */
    charge: (sum: { invoice: string; number: string; cents: number; customer: string }) =>
      post<Charge>(
        "/v1/payment_intents",
        {
          amount: sum.cents,
          currency: "usd",
          customer: sum.customer,
          allowed_payment_method_types: { 0: "card" },
          description: `Invoice ${sum.number}`,
          metadata: { invoice: sum.invoice },
        },
        `invoice-${sum.invoice}`,
      ),
    look: (id: string) => call<Charge>("GET", `/v1/payment_intents/${part(id)}?${form({ expand })}`),
    /** The payment of an invoice whose name we never got to hear. */
    async find(invoice: string, customer: string): Promise<Charge | undefined> {
      for (let after: string | undefined; ; ) {
        const query = form({ customer, limit: 100, starting_after: after, expand: { 0: "data.latest_charge" } });
        const { data, has_more } = await call<{ data: Charge[]; has_more: boolean }>(
          "GET",
          `/v1/payment_intents?${query}`,
        );
        const found = data.find((charge) => charge.metadata.invoice === invoice);
        if (found || !has_more) return found;
        after = data.at(-1)!.id;
      }
    },
    /** Takes the money. The customer is not there, so a bank that wants to ask them refuses. */
    confirm: (id: string, method: string, once: string) =>
      post<Charge>(
        `/v1/payment_intents/${part(id)}/confirm`,
        { payment_method: method, off_session: true, expand },
        `confirm-${once}`,
      ),
    async cancel(id: string) {
      try {
        await post(`/v1/payment_intents/${part(id)}/cancel`, {}, `cancel-${id}`);
      } catch (error) {
        // It is over already.
        if (!(error instanceof ProviderError) || error.code !== "payment_intent_unexpected_state") throw error;
      }
    },
  };
}
export type Stripe = ReturnType<typeof stripe>;
