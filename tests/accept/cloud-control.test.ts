import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract, type PlanName, plans, sizes } from "@hirz/contracts";
import { ProviderError, stripe } from "@hirz/providers";
import { sql } from "drizzle-orm";
import { billingDue, collect, monthsAfter, periodAt } from "../../apps/api/src/modules/billing/engine";
import { container } from "../support/container";
import { secure } from "../support/second-factor";
import { join, owner, refused, type TestServer, testServer } from "../support/server";
import { stripeStandIn } from "../support/services/stripe";

const { billing, organizations, projects, secrets, server: administration } = contract;
const bank = stripeStandIn();
let server: TestServer;
type Boss = Awaited<ReturnType<typeof owner>>;
let runs: Boss;
beforeAll(async () => {
  server = await testServer({ STRIPE_SECRET_KEY: bank.key }, { send: bank.send });
  runs = await owner(server, "Operator");
  await secure(runs);
}, 60_000);
afterAll(() => server.stop());

const idOf = async (who: Boss) => (await who.call(organizations.session)).organization!.id;
async function withCard(name: string, card: Parameters<typeof bank.enter>[1] = {}) {
  const boss = await owner(server, name);
  await enter(boss, card);
  return boss;
}
async function enter(boss: Boss, card: Parameters<typeof bank.enter>[1] = {}) {
  const { url } = await boss.call(billing.card);
  await boss.call(billing.saveCard, { body: { session: bank.enter(url, card).session } });
}
const choose = (boss: Boss, plan: Exclude<PlanName, "own">) => boss.call(billing.choose, { body: { plan } });
const query = (text: ReturnType<typeof sql>) => server.services.system.execute<any>(text);
/** Everything that is waiting is due now, as after some time. */
const later = async (org: string) => {
  await query(
    sql`update invoices set next_try_at = now(), busy_until = null where org_id = ${org} and state in ('open', 'unknown', 'failed')`,
  );
  const { rows } = await query(
    sql`select id from invoices where org_id = ${org} and state in ('open', 'unknown', 'failed')`,
  );
  for (const { id } of rows) await collect(server.services, { id });
};
const takenFrom = async (org: string) => {
  const { rows } = await query(sql`select customer from accounts where org_id = ${org}`);
  return bank.taken.filter((one) => one.customer === rows[0]?.customer).map((one) => one.cents);
};

test("a plan holds nothing but a price, sizes, support and hosting", () => {
  for (const plan of Object.values(plans)) {
    expect(Object.keys(plan).sort()).toEqual(["cents", "hosting", "size", "support"]);
    expect(Object.keys(plan.size)).toEqual([...sizes]);
  }
});

test("no part of the server asks for the plan, except the one that counts and the one that sends the bill", async () => {
  const uses: string[] = [];
  for await (const file of new Bun.Glob("apps/api/src/**/*.ts").scan(`${import.meta.dir}/../..`)) {
    const text = await Bun.file(`${import.meta.dir}/../../${file}`).text();
    if (/\b(accountOf|sizeOf|plans\b\[|accounts\.plan|\.plan ===)/.test(text)) uses.push(file);
  }
  expect(uses.filter((file) => !file.includes("/modules/billing/"))).toEqual([]);
});

test("on the free plan everything works that others keep for those who pay", async () => {
  const boss = await owner(server, "Free");
  expect(await boss.call(billing.get)).toMatchObject({ plan: "free", cents: 0, size: plans.free.size, card: null });
  const { slug: project } = await boss.call(projects.create, { body: { name: "Shop" } });
  await boss.call(secrets.write, { project, body: { environment: "dev", secrets: [{ name: "KEY", value: "value" }] } });
  await boss.call(organizations.createRole, {
    body: { scope: "project", slug: "reader", name: "Reader", rules: [{ effect: "allow", actions: ["secrets.list"] }] },
  });
  await boss.call(contract.groups.create, { body: { name: "Team" } });
  await boss.call(contract.policies.create, {
    project,
    body: {
      name: "Two eyes",
      kind: "change",
      environments: ["prod"],
      steps: [{ approvers: [{ kind: "user", id: boss.person.id }], needed: 1 }],
    },
  } as never);
  await boss.call(contract.audit.list, {});
  await boss.call(contract.machines.create, { body: { name: "ci" } });
  await boss.call(contract.templates.list);
  await boss.call(contract.signIn.addDomain, { body: { domain: `${crypto.randomUUID()}.example.com` } });
  await boss.call(contract.shares.create, { body: { kind: "send", content: Buffer.from("x").toString("base64url") } });
  await boss.call(organizations.create, { body: { name: "Branch", parent: true } });
});

test("a plan has room for so much and not one more, also when many ask at once; what is there stays readable", async () => {
  const boss = await owner(server, "Full");
  const all = await Promise.allSettled(
    Array.from({ length: 9 }, (_, i) => boss.call(projects.create, { body: { name: `P${i}` } })),
  );
  expect(all.filter((one) => one.status === "fulfilled")).toHaveLength(plans.free.size.projects);
  const no = await refused(boss.call(projects.create, { body: { name: "One more" } }));
  expect(no).toMatchObject({ status: 403, code: "limit_reached", details: { what: "projects", max: 5, used: 5 } });
  // A sub-organisation lives from the same plan.
  await boss.call(organizations.create, { body: { name: "Branch", parent: true } });
  expect((await refused(boss.call(projects.create, { body: { name: "There" } }))).code).toBe("limit_reached");

  const org = await owner(server, "Small");
  const { slug: project } = await org.call(projects.create, { body: { name: "Shop" } });
  await runs.call(administration.setPlan, {
    organization: await idOf(org),
    body: { plan: "free", size: { secrets: 2, people: 2 } },
  });
  const write = (...names: string[]) =>
    org.call(secrets.write, {
      project,
      body: { environment: "dev", secrets: names.map((name) => ({ name, value: "v" })) },
    });
  await write("A", "B");
  expect((await refused(write("C"))).code).toBe("limit_reached");
  await write("A");
  await join(server, org, "Second");
  expect(
    (await refused(org.call(organizations.invite, { body: { email: "third@example.com", role: "member" } }))).code,
  ).toBe("limit_reached");
  await runs.call(administration.setPlan, {
    organization: await idOf(org),
    body: { plan: "free", size: { secrets: 1, people: 1 } },
  });
  expect((await org.call(secrets.list, { project, query: { environment: "dev", reveal: true } })).items).toHaveLength(
    2,
  );
});

test("choosing a plan asks for a card, takes the sum once and gives a receipt", async () => {
  const boss = await owner(server, "Buyer");
  expect(await refused(choose(boss, "team"))).toMatchObject({ code: "payment_needed", details: { card: true } });
  // Somebody else's session at the payment service is not taken over.
  const other = await owner(server, "Other");
  const { url } = await other.call(billing.card);
  expect((await refused(boss.call(billing.saveCard, { body: { session: bank.enter(url).session } }))).code).toBe(
    "invalid_request",
  );
  await enter(boss, { last4: "1111" });
  await choose(boss, "team");
  const now = await boss.call(billing.get);
  expect(now).toMatchObject({ plan: "team", cents: 2500, waiting: null, card: { brand: "visa", last4: "1111" } });
  const { items } = await boss.call(billing.invoices, {});
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({
    state: "paid",
    cents: 2500,
    kind: "start",
    receipt: expect.stringContaining("receipts"),
  });
  expect(await takenFrom(await idOf(boss))).toEqual([2500]);
  await choose(boss, "team");
  expect(await takenFrom(await idOf(boss))).toEqual([2500]);
});

test("a bigger plan costs the rest of the month, and a smaller one begins when what was paid for ends", async () => {
  const boss = await withCard("Mover");
  const org = await idOf(boss);
  await choose(boss, "team");
  await query(
    sql`update accounts set started_at = now() - interval '15 days', period_end = (now() - interval '15 days') + interval '1 month' where org_id = ${org}`,
  );
  await choose(boss, "business");
  const [, difference = 0] = await takenFrom(org);
  expect(difference).toBeGreaterThan((19_900 - 2500) * 0.4);
  expect(difference).toBeLessThan((19_900 - 2500) * 0.6);
  await choose(boss, "free");
  expect(await boss.call(billing.get)).toMatchObject({ plan: "business", next: "free" });
  await choose(boss, "business");
  expect(await boss.call(billing.get)).toMatchObject({ plan: "business", next: null });
  await choose(boss, "team");
  await query(
    sql`update accounts set started_at = now() - interval '1 month 1 minute', period_end = now() - interval '1 minute' where org_id = ${org}`,
  );
  await billingDue(server.services);
  await billingDue(server.services);
  await later(org);
  expect(await boss.call(billing.get)).toMatchObject({ plan: "team", next: null, waiting: null });
  expect((await takenFrom(org)).slice(2)).toEqual([2500]);
});

test("whichever answer of the payment service is lost, the sum is taken exactly once", async () => {
  const before = bank.asked;
  const plain = await withCard("Plain");
  const first = bank.asked;
  await choose(plain, "team");
  const steps = bank.asked - first;
  expect(steps).toBeGreaterThanOrEqual(2);
  expect(before).toBeLessThan(first);
  for (const when of ["before", "after"] as const)
    for (let at = 1; at <= steps; at++) {
      const boss = await withCard(`Lost ${when} ${at}`);
      const org = await idOf(boss);
      bank.lose = { at: bank.asked + at, when };
      await choose(boss, "team");
      bank.lose = undefined;
      const { plan, waiting } = await boss.call(billing.get);
      // Not known is said as it is, and nobody can pay a second time meanwhile.
      expect({ when, at, plan, state: waiting?.state }).toEqual({ when, at, plan: "free", state: "unknown" });
      expect((await refused(choose(boss, "business"))).code).toBe("in_use");
      await Promise.all([later(org), later(org), later(org)]);
      await later(org);
      expect({ when, at, taken: await takenFrom(org) }).toEqual({ when, at, taken: [2500] });
      expect((await boss.call(billing.get)).plan).toBe("team");
    }
}, 60_000);

test("a payment whose name was lost for longer than its key lives is found by its invoice", async () => {
  const boss = await withCard("Long");
  const org = await idOf(boss);
  bank.lose = { at: bank.asked + 1, when: "after" };
  await choose(boss, "team");
  bank.lose = undefined;
  const invoice = (await boss.call(billing.get)).waiting!.id;
  const made = bank.payments.filter((payment) => payment.metadata.invoice === invoice);
  expect(made).toHaveLength(1);
  bank.forgetKeys();
  await later(org);
  expect(bank.payments.filter((payment) => payment.metadata.invoice === invoice)).toHaveLength(1);
  expect(await takenFrom(org)).toEqual([2500]);
});

test("a renewal that fails is tried again, told to the owners, and ends on the free plan with everything still there", async () => {
  const boss = await withCard("Broke");
  const org = await idOf(boss);
  const { slug: project } = await boss.call(projects.create, { body: { name: "Shop" } });
  await boss.call(secrets.write, { project, body: { environment: "dev", secrets: [{ name: "KEY", value: "v" }] } });
  await choose(boss, "team");
  await enter(boss, { works: false, decline: "insufficient_funds" });
  await query(
    sql`update accounts set started_at = now() - interval '1 month 1 minute', period_end = now() - interval '1 minute' where org_id = ${org}`,
  );
  await billingDue(server.services);
  await later(org);
  expect((await boss.call(billing.get)).waiting).toMatchObject({ state: "failed", problem: "insufficient_funds" });
  expect((await boss.call(billing.get)).plan).toBe("team");
  const { items } = await boss.call(contract.notices.list, {});
  expect(items[0]).toMatchObject({ kind: "payment-failed", page: "/settings?view=plan" });
  // Nothing is asked for before the third day.
  const { rows } = await query(
    sql`select extract(epoch from next_try_at - created_at)::float8 / 86400 as days from invoices where org_id = ${org} and state = 'failed'`,
  );
  expect(rows[0].days).toBeCloseTo(3, 1);
  await query(
    sql`update invoices set created_at = now() - interval '15 days' where org_id = ${org} and state = 'failed'`,
  );
  await later(org);
  expect(await boss.call(billing.get)).toMatchObject({ plan: "free", waiting: null });
  expect(
    (await boss.call(secrets.list, { project, query: { environment: "dev", reveal: true } })).items[0],
  ).toMatchObject({ value: "v" });
  // And a new card brings the plan back.
  await enter(boss);
  await choose(boss, "team");
  expect((await boss.call(billing.get)).plan).toBe("team");
  expect(await takenFrom(org)).toEqual([2500, 2500]);
});

test("a new card pays at once what the old one did not", async () => {
  const boss = await withCard("Changer");
  const org = await idOf(boss);
  await choose(boss, "team");
  await enter(boss, { works: false });
  await query(
    sql`update accounts set started_at = now() - interval '1 month 1 minute', period_end = now() - interval '1 minute' where org_id = ${org}`,
  );
  await billingDue(server.services);
  await later(org);
  await enter(boss);
  expect(await boss.call(billing.get)).toMatchObject({ plan: "team", waiting: null });
  expect(await takenFrom(org)).toEqual([2500, 2500]);
});

test("a card that is refused when a plan is chosen changes nothing, and nothing is kept waiting", async () => {
  const boss = await withCard("Refused", { works: false, decline: "lost_card" });
  await choose(boss, "team");
  expect(await boss.call(billing.get)).toMatchObject({ plan: "free", waiting: null });
  expect((await boss.call(billing.invoices, {})).items[0]).toMatchObject({ state: "void", problem: "lost_card" });
});

test("nobody pays while nobody gets in, and the time in between is not asked for", async () => {
  const boss = await withCard("Paused");
  const org = await idOf(boss);
  await choose(boss, "team");
  await runs.call(administration.suspendOrganization, { organization: org, body: { reason: "A question" } });
  await query(
    sql`update accounts set started_at = now() - interval '3 months 2 days', period_end = now() - interval '2 months 2 days' where org_id = ${org}`,
  );
  await billingDue(server.services);
  await later(org);
  expect(await takenFrom(org)).toEqual([2500]);
  await runs.call(administration.openOrganization, { organization: org });
  await billingDue(server.services);
  await later(org);
  expect(await takenFrom(org)).toEqual([2500, 2500]);
  expect(Date.parse((await boss.call(billing.get)).until!)).toBeGreaterThan(Date.now() + 25 * 86_400_000);
});

test("requests are counted, and going over them stops nothing", async () => {
  const boss = await owner(server, "Busy");
  for (let i = 0; i < 20; i++) await boss.call(projects.list);
  await server.services.usage.write();
  const { used, days } = await boss.call(billing.get);
  expect(used.requests).toBeGreaterThanOrEqual(20);
  expect(days.at(-1)!.requests).toBe(used.requests);
  await query(sql`update usage_days set requests = 300000 where org_id = ${await idOf(boss)}`);
  await billingDue(server.services);
  await billingDue(server.services);
  await boss.call(projects.list);
  const { items } = await boss.call(contract.notices.list, {});
  expect(items.filter((notice) => notice.kind === "requests-over")).toHaveLength(1);
});

test("only those who may see the plan, and only their own", async () => {
  const boss = await withCard("Mine");
  const member = await join(server, boss, "Helper");
  expect((await refused(member.call(billing.get))).status).toBe(403);
  await choose(boss, "team");
  const other = await owner(server, "Stranger");
  expect((await other.call(billing.invoices, {})).items).toEqual([]);
});

test("a server that sells nothing has no plans and no limits", async () => {
  const own = await testServer();
  try {
    const boss = await owner(own);
    expect(await boss.call(billing.get)).toMatchObject({ plan: null, size: { people: null, projects: null } });
    expect((await refused(choose(boss, "team"))).status).toBe(404);
    for (let i = 0; i < 7; i++) await boss.call(projects.create, { body: { name: `P${i}` } });
  } finally {
    await own.stop();
  }
}, 30_000);

test("the months of a plan do not drift", () => {
  const start = new Date("2027-01-31T10:00:00Z");
  expect([1, 2, 3].map((n) => monthsAfter(start, n).toISOString().slice(0, 10))).toEqual([
    "2027-02-28",
    "2027-03-31",
    "2027-04-30",
  ]);
  expect(periodAt(start, new Date("2027-03-01T00:00:00Z")).until.toISOString().slice(0, 10)).toBe("2027-03-31");
});

test("an address has to be confirmed where that is asked for", async () => {
  const strict = await testServer({ HIRZ_CONFIRM_EMAIL: "true", SMTP_URL: "smtp://localhost:1" });
  try {
    const client = strict.client();
    const person = await client.signUp("New");
    expect((await refused(client.call(organizations.session))).status).toBe(401);
    expect((await client.signIn(person.email, person.password)).status).toBe(403);
    const link = /http\S+/.exec(strict.mails.at(-1)!.text)![0];
    await client.fetch(link.replace(/^https?:\/\/[^/]+/, ""));
    expect((await client.call(organizations.session)).actor.email).toBe(person.email);
  } finally {
    await strict.stop();
  }
}, 30_000);

/** Stripe's own mock checks every parameter against the description of its API. */
test("Stripe understands what is asked, as far as its own mock can tell", async () => {
  const mock = await container("stripe/stripe-mock:latest", {
    port: 12111,
    ready: (at) =>
      fetch(`http://${at}/v1/customers`, { headers: { authorization: "Bearer sk_test_123" } }).then((r) => r.ok),
  });
  try {
    const seen: number[] = [];
    const pay = stripe(
      "sk_test_123",
      async (url, init) => {
        const answer = await fetch(url, init);
        seen.push(answer.status);
        return answer;
      },
      mock.url,
    );
    await pay.customer("org", "Name");
    await pay.cardPage("cus_1", { done: "https://a.example/x?card={CHECKOUT_SESSION_ID}", back: "https://a.example" });
    await pay.card("cs_test_1", "cus_1").catch(() => {});
    await pay.charge({ invoice: "i", number: "2026-000001", cents: 2500, customer: "cus_1" });
    await pay.look("pi_1");
    await pay.find("i", "cus_1");
    await pay.confirm("pi_1", "pm_1", "once");
    await pay.cancel("pi_1");
    expect(seen).toEqual(seen.map(() => 200));
    expect(seen).toHaveLength(8);
    await expect(stripe("sk_test_123", fetch, `${mock.url}/nowhere`).look("x")).rejects.toBeInstanceOf(ProviderError);
  } finally {
    await mock.stop();
  }
}, 60_000);
