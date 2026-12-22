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

import { createHmac } from "node:crypto";

const password = "a long enough password";

/** RFC 6238, as an authenticator application does it. */
function code(secret: string, at = Date.now()) {
  const bits = [...secret.replace(/=+$/, "")]
    .map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0"))
    .join("");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => Number.parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const hash = createHmac("sha1", key).update(counter).digest();
  const offset = hash.at(-1)! & 15;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
async function enable(client: Client) {
  const response = await client.fetch("/api/auth/two-factor/enable", {
    method: "POST",
    body: { password },
  });
  const { totpURI, backupCodes } = await response.json();
  const secret = new URL(totpURI).searchParams.get("secret")!;
  return {
    secret,
    backupCodes: backupCodes as string[],
    confirm: (value: string) =>
      client.fetch("/api/auth/two-factor/verify-totp", { method: "POST", body: { code: value } }),
  };
}

test("with enforcement on, a member without a second factor reaches nothing but the set-up page", async () => {
  const other = await join(server, me, "Other");
  expect(
    (
      await refused(
        me.call(contract.organizations.update, {
          body: { settings: { requireSecondFactor: true } },
        }),
      )
    ).code,
  ).toBe("protected");
  const mine = await enable(me);
  expect((await mine.confirm(code(mine.secret))).ok).toBe(true);
  await me.call(contract.organizations.update, {
    body: { settings: { requireSecondFactor: true } },
  });

  const reached: string[] = [];
  for (const [id, entry] of server.api.entries) {
    if (entry.open) continue;
    const answer = await refused(
      other.call(entry.route, {
        project: "x",
        member: "x",
        environment: "x",
        name: "x",
        query: { environment: "dev" },
      } as never),
    ).catch(() => null);
    if (!answer || !["second_factor_needed", "invalid_request"].includes(answer.code))
      reached.push(`${id} ${answer?.code}`);
  }
  expect(reached).toEqual([]);
  expect((await other.call(contract.organizations.session)).needsSecondFactor).toBe(true);
  const theirs = await enable(other);
  expect((await theirs.confirm(code(theirs.secret))).ok).toBe(true);
  await other.call(contract.projects.list);
}, 30_000);

test("a used code and a used recovery code are refused the second time", async () => {
  const client = server.client();
  const person = await client.signUp("Twice");
  const { secret, backupCodes, confirm } = await enable(client);
  // One step ahead is still accepted, so set-up and sign-in use different codes.
  expect((await confirm(code(secret, Date.now() - 30_000))).ok).toBe(true);
  const signIn = async (path: string, value: string) => {
    const device = server.client();
    const first = await device.signIn(person.email, password);
    expect((await first.json()).twoFactorRedirect).toBe(true);
    expect((await refused(device.call(contract.organizations.session))).status).toBe(401);
    const response = await device.fetch(path, { method: "POST", body: { code: value } });
    return {
      ok: response.ok,
      signedIn: (await device.call(contract.organizations.session).catch(() => null)) !== null,
    };
  };
  const now = code(secret);
  expect(await signIn("/api/auth/two-factor/verify-totp", now)).toEqual({
    ok: true,
    signedIn: true,
  });
  expect(await signIn("/api/auth/two-factor/verify-totp", now)).toEqual({
    ok: false,
    signedIn: false,
  });
  const recovery = "/api/auth/two-factor/verify-backup-code";
  expect(await signIn(recovery, backupCodes[0]!)).toEqual({ ok: true, signedIn: true });
  expect(await signIn(recovery, backupCodes[0]!)).toEqual({ ok: false, signedIn: false });
});
