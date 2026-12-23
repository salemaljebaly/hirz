import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { type Client, join, owner, refused, type TestServer, testServer } from "../support/server";

let server: TestServer;
let me: Awaited<ReturnType<typeof owner>>;
beforeAll(async () => {
  server = await testServer();
  me = await owner(server);
}, 60_000);
afterAll(() => server.stop());

const password = "a long enough password";

test("a wrong password answers in the same time and with the same text for a known and an unknown email", async () => {
  const visitor = server.client();
  const times: Record<string, number[]> = { known: [], unknown: [] };
  const texts = new Set<string>();
  for (let i = 0; i < 9; i++) {
    for (const [kind, email] of [
      ["known", me.person.email],
      ["unknown", `nobody-${i}@example.com`],
    ] as const) {
      const start = performance.now();
      const response = await visitor.signIn(email, "wrong password here");
      texts.add(`${response.status} ${await response.text()}`);
      times[kind]!.push(performance.now() - start);
    }
  }
  expect(texts.size).toBe(1);
  const middle = (list: number[]) => list.sort((a, b) => a - b)[4]!;
  expect(Math.abs(middle(times.known!) - middle(times.unknown!))).toBeLessThan(0.35 * middle(times.known!));
}, 30_000);

test("a password reset ends every other session", async () => {
  const phone = server.client();
  const person = await phone.signUp("Reset");
  const laptop = server.client();
  expect((await laptop.signIn(person.email, password)).ok).toBe(true);
  await server.client().fetch("/api/auth/request-password-reset", {
    method: "POST",
    body: { email: person.email, redirectTo: "/reset" },
  });
  const mail = server.mails.findLast((m) => m.to === person.email)!;
  const token = mail.text.match(/reset-password\/([\w-]+)/)![1]!;
  const fresh = "another long password";
  const reset = () =>
    server.client().fetch("/api/auth/reset-password", { method: "POST", body: { newPassword: fresh, token } });
  expect((await reset()).ok).toBe(true);
  expect((await reset()).ok).toBe(false);
  for (const client of [phone, laptop])
    expect((await refused(client.call(contract.organizations.session))).status).toBe(401);
  expect((await server.client().signIn(person.email, password)).ok).toBe(false);
  expect((await server.client().signIn(person.email, fresh)).ok).toBe(true);
});

test("asking for a reset says the same for an unknown email", async () => {
  const ask = async (email: string) => {
    const response = await server
      .client()
      .fetch("/api/auth/request-password-reset", { method: "POST", body: { email } });
    return `${response.status} ${await response.text()}`;
  };
  expect(await ask(me.person.email)).toBe(await ask("nobody@example.com"));
});

test("limits per account and per address hold when the address header is forged", async () => {
  const direct = await testServer({ HIRZ_TRUSTED_PROXIES: "0" });
  try {
    await underAttack(direct);
  } finally {
    await direct.stop();
  }
}, 60_000);

async function underAttack(server: TestServer) {
  const victim = server.client();
  const { email } = await victim.signUp("Victim");
  const statuses: number[] = [];
  for (let i = 0; i < 14; i++) {
    const response = await server.client().fetch("/api/auth/sign-in/email", {
      method: "POST",
      body: { email, password: "wrong password here" },
      headers: {
        "x-forwarded-for": `198.51.100.${i}`,
        "x-hirz-address": `198.51.100.${i}`,
        "x-real-ip": `198.51.100.${i}`,
      },
    });
    statuses.push(response.status);
  }
  expect(statuses.filter((s) => s === 429).length).toBeGreaterThan(0);
  expect(statuses.filter((s) => s === 401).length).toBeLessThanOrEqual(10);
  const spray: number[] = [];
  for (let i = 0; i < 25; i++) {
    spray.push(
      (
        await server.client().fetch("/api/auth/sign-in/email", {
          method: "POST",
          body: { email: `s${i}@example.com`, password: "wrong password here" },
          headers: { "x-forwarded-for": `203.0.113.${i}` },
        })
      ).status,
    );
  }
  expect(spray.at(-1)).toBe(429);
}

test("a request that did not come from the dashboard cannot use the cookie to change something", async () => {
  const response = await me.fetch("/v1/projects", {
    method: "POST",
    body: { name: "Forged" },
    headers: { origin: "https://evil.example" },
  });
  expect(response.status).toBe(403);
});
void join;

export type { Client };

test("a server for invited people lets in the first person, and then only who is invited", async () => {
  const closed = await testServer({ HIRZ_SIGN_UP: "invited" });
  try {
    const first = await owner(closed);
    const signUp = (email: string) =>
      closed.client().fetch("/api/auth/sign-up/email", { method: "POST", body: { email, name: "N", password } });
    expect((await signUp("nobody@example.com")).status).toBe(403);
    await first.call(contract.organizations.invite, { body: { email: "guest@example.com" } });
    expect((await signUp("guest@example.com")).ok).toBe(true);
    expect((await closed.client().call(contract.organizations.signIn)).signUp).toBe(false);
  } finally {
    await closed.stop();
  }
}, 30_000);

test("a new server that is open to the internet belongs to whoever has the link of its installation", async () => {
  const code = "the-code-that-the-installation-showed";
  const fresh = await testServer({ HIRZ_SETUP_CODE: code });
  try {
    const signUp = (email: string, given?: string) =>
      fresh.client().fetch("/api/auth/sign-up/email", {
        method: "POST",
        body: { email, name: "N", password },
        headers: given ? { "x-hirz-setup-code": given } : {},
      });
    for (const given of [undefined, "", "the-code-that-somebody-guessed"]) {
      const refused = await signUp("stranger@example.com", given);
      expect([refused.status, (await refused.json()).code]).toEqual([403, "SETUP_CODE_NEEDED"]);
    }
    expect((await signUp("boss@example.com", code)).ok).toBe(true);
    // Now it is a server like any other, and the code opens nothing more.
    expect((await signUp("colleague@example.com")).ok).toBe(true);
  } finally {
    await fresh.stop();
  }
}, 30_000);
