import type { Fetch } from "@hirz/providers";
import { answers, withToken } from "./stand-in";

type Payment = {
  id: string;
  amount: number;
  customer: string;
  status: string;
  metadata: Record<string, string>;
  last_payment_error: { code: string; decline_code?: string } | null;
};
export type Loss = { at: number; when: "before" | "after" };

/**
 * Behaves as the documentation of Stripe says: a payment succeeds once, and
 * the same idempotency key gives the same answer, refusals included.
 */
export function stripeStandIn(key = "sk_test_stand_in") {
  const payments: Payment[] = [];
  const customers = new Map<string, { name: string }>();
  const sessions = new Map<string, { customer: string; method: string | null; url: string; done: string }>();
  const cards = new Map<string, { brand: string; last4: string; works: boolean; decline?: string }>();
  const answered = new Map<string, { sent: string; status: number; body: object }>();
  /** Money that moved, one line for each time. */
  const taken: { customer: string; cents: number; payment: string }[] = [];
  let count = 0;
  const name = (kind: string) => `${kind}_${String(++count).padStart(4, "0")}`;
  const refuse = (status: number, code: string, more = {}) => ({
    status,
    body: { error: { type: "x", code, ...more } },
  });
  const fine = (body: object) => ({ status: 200, body });
  type Result = { status: number; body: object };

  const show = (payment: Payment) => ({
    ...payment,
    latest_charge:
      payment.status === "succeeded" ? { receipt_url: `https://pay.stripe.com/receipts/${payment.id}` } : null,
  });
  /** Runs once for each key. */
  const once =
    (run: (form: URLSearchParams, params: Record<string, string>) => Result) =>
    ({ request, text, params }: { request: Request; text: string; params: Record<string, string> }) => {
      const id = request.headers.get("idempotency-key");
      if (!id) throw new Error("Stripe was asked to change something without an idempotency key.");
      const before = answered.get(id);
      const sent = `${new URL(request.url).pathname}?${text}`;
      if (before && before.sent !== sent)
        return Response.json({ error: { type: "idempotency_error" } }, { status: 400 });
      const result = before ?? { sent, ...run(new URLSearchParams(text), params) };
      answered.set(id, result);
      return Response.json(result.body, { status: result.status });
    };
  const find = (id: string) => payments.find((payment) => payment.id === id);

  const route = answers(
    {
      "POST /v1/customers": once((form) => {
        const id = name("cus");
        customers.set(id, { name: form.get("name")! });
        return fine({ id });
      }),
      "POST /v1/checkout/sessions": once((form) => {
        const id = name("cs");
        const url = `https://checkout.stripe.com/c/pay/${id}`;
        sessions.set(id, { customer: form.get("customer")!, method: null, url, done: form.get("success_url")! });
        return fine({ id, url });
      }),
      "GET /v1/checkout/sessions/{id}": ({ params }) => {
        const session = sessions.get(params.id!);
        if (!session) return 404;
        const card = session.method && cards.get(session.method);
        return {
          customer: session.customer,
          setup_intent: card
            ? {
                status: "succeeded",
                payment_method: {
                  id: session.method,
                  card: { brand: card.brand, last4: card.last4, exp_month: 11, exp_year: 2030 },
                },
              }
            : { status: "requires_payment_method", payment_method: null },
        };
      },
      "GET /v1/payment_intents": ({ query }) => {
        const mine = payments.filter((p) => p.customer === query.get("customer")).reverse();
        const from = mine.findIndex((p) => p.id === query.get("starting_after")) + 1;
        const limit = Number(query.get("limit"));
        return { data: mine.slice(from, from + limit).map(show), has_more: mine.length > from + limit };
      },
      "POST /v1/payment_intents": once((form) => {
        const payment: Payment = {
          id: name("pi"),
          amount: Number(form.get("amount")),
          customer: form.get("customer")!,
          status: "requires_payment_method",
          metadata: { invoice: form.get("metadata[invoice]")! },
          last_payment_error: null,
        };
        payments.push(payment);
        return fine(show(payment));
      }),
      "GET /v1/payment_intents/{id}": ({ params }) => {
        const payment = find(params.id!);
        return payment ? show(payment) : 404;
      },
      "POST /v1/payment_intents/{id}/confirm": once((form, params) => {
        const payment = find(params.id!);
        if (!payment) return refuse(404, "resource_missing");
        if (payment.status !== "requires_payment_method") return refuse(400, "payment_intent_unexpected_state");
        const card = cards.get(form.get("payment_method")!);
        if (!card?.works) {
          payment.last_payment_error = { code: "card_declined", decline_code: card?.decline ?? "generic_decline" };
          return refuse(402, card?.decline ?? "card_declined", { payment_intent: show(payment) });
        }
        Object.assign(payment, { status: "succeeded", last_payment_error: null });
        taken.push({ customer: payment.customer, cents: payment.amount, payment: payment.id });
        return fine(show(payment));
      }),
      "POST /v1/payment_intents/{id}/cancel": once((_, params) => {
        const payment = find(params.id!);
        if (payment?.status !== "requires_payment_method") return refuse(400, "payment_intent_unexpected_state");
        payment.status = "canceled";
        return fine(show(payment));
      }),
    },
    withToken(key),
  );

  const stand = {
    key,
    taken,
    payments,
    sessions,
    asked: 0,
    /** What Stripe does after a day: the keys are gone, and the same one runs again. */
    forgetKeys: () => answered.clear(),
    /** Loses one request, before Stripe got it or after it did what was asked. */
    lose: undefined as Loss | undefined,
    routes: { "api.stripe.com": route },
    /** What happens on the page of Stripe. */
    enter(url: string, card: { last4?: string; works?: boolean; decline?: string } = {}) {
      const id = url.split("/").at(-1)!;
      const session = sessions.get(id)!;
      session.method = name("pm");
      cards.set(session.method, { brand: "visa", last4: "4242", works: true, ...card });
      return { session: id, back: session.done.replace("{CHECKOUT_SESSION_ID}", id) };
    },
    send: (async (input, init) => {
      const request = new Request(input as string, init);
      if (new URL(request.url).host !== "api.stripe.com") return fetch(input as string, init);
      stand.asked++;
      const lost = stand.lose?.at === stand.asked && stand.lose.when;
      const gone = Object.assign(new Error("The operation timed out."), { name: "TimeoutError" });
      if (lost === "before") throw gone;
      const answer = await route(request);
      if (lost === "after") throw gone;
      return answer;
    }) as Fetch,
  };
  return stand;
}
