import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { contract } from "@hirz/contracts";
import type { Rule } from "@hirz/db";
import { can, organizationActions, projectActions } from "@hirz/permissions";
import { narrowed } from "../../apps/api/src/modules/oauth-apps";
import { type Client, join, owner, refused, type TestServer, testServer } from "../support/server";

const { oauthApps, organizations, projects, secrets, tokens } = contract;
const back = "https://tool.example/back";
let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
beforeAll(async () => {
  server = await testServer();
  boss = await owner(server, "Boss");
  for (const name of ["Shop", "Vault"]) {
    await boss.call(projects.create, { body: { name } });
    const list = [{ name: "KEY", value: `value of ${name}` }];
    await boss.call(secrets.write, { project: name.toLowerCase(), body: { environment: "dev", secrets: list } });
  }
}, 30_000);
afterAll(() => server.stop());

const register = (scopes: string[], more = {}) =>
  boss.call(oauthApps.create, {
    body: { name: `Tool ${randomBytes(3).toString("hex")}`, redirectUris: [back], scopes, ...more },
  });
type App = { id: string; clientSecret: string };
type Answer = { status: number; body: Record<string, string> & { expires_in: number } };
const ask = async (app: App, form: Record<string, string>): Promise<Answer> => {
  const response = await fetch(`${server.url}/oauth/token`, {
    method: "POST",
    headers: { authorization: `Basic ${Buffer.from(`${app.id}:${app.clientSecret}`).toString("base64")}` },
    body: new URLSearchParams(form),
  });
  return { status: response.status, body: (await response.json()) as Answer["body"] };
};
const proof = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};
/** The whole way: the person allows it, and the program turns the code into tokens. */
async function allow(client: Client, app: App, scope?: string) {
  const { verifier, challenge } = proof();
  const { redirect } = await client.call(oauthApps.approve, {
    body: { client_id: app.id, redirect_uri: back, code_challenge: challenge, state: "s 1", ...(scope && { scope }) },
  });
  const url = new URL(redirect);
  expect([url.origin + url.pathname, url.searchParams.get("state")]).toEqual([back, "s 1"]);
  return {
    grant_type: "authorization_code",
    code: url.searchParams.get("code")!,
    code_verifier: verifier,
    redirect_uri: back,
  };
}
const code = async (work: Promise<unknown>) => (await refused(work)).code;
const as = (token: string) => Object.assign(server.client(), { token });
const read = (token: string, project: string) =>
  as(token).call(secrets.list, { project, query: { environment: "dev", reveal: true } });

test("a program acts for a person, never with more than the person or the scopes", async () => {
  const app = await register(["project.read", "secrets.list", "secrets.read", "secrets.write"]);
  const kim = await join(server, boss, "Kim");
  await boss.call(projects.grant, {
    project: "shop",
    body: { principal: { kind: "user", id: kim.person.id }, role: "viewer" },
  });
  const { status, body } = await ask(app, await allow(kim, app));
  expect(status).toBe(200);
  expect(body.token_type).toBe("Bearer");
  expect((await boss.call(oauthApps.list)).items.find((one) => one.id === app.id)!.people).toBe(1);
  expect(body.expires_in).toBeWithin(3590, 3601);
  const mine = as(body.access_token!);
  expect((await mine.call(projects.list)).items.map((p) => p.slug)).toEqual(["shop"]);
  const write = (token: string) =>
    as(token).call(secrets.write, {
      project: "shop",
      body: { environment: "dev", secrets: [{ name: "N", value: "v" }] },
    });
  // The scope allows writing, but the person only reads.
  expect(await code(write(body.access_token!))).toBe("not_allowed");
  expect(["not_found", "not_allowed"]).toContain(await code(read(body.access_token!, "vault")));
  // The person may do everything, but the scopes allow little.
  const small = await ask(app, await allow(boss, app, "project.read secrets.list"));
  expect(small.body.scope).toBe("project.read secrets.list");
  expect(await code(write(small.body.access_token!))).toBe("not_allowed");
  expect(await code(as(small.body.access_token!).call(organizations.members, {}))).toBe("not_allowed");
  expect(await code(as(small.body.access_token!).call(tokens.create, { body: { name: "x", days: 1 } }))).toBe(
    "not_allowed",
  );
  // What the person loses, the program loses on the next request.
  const { items } = await boss.call(organizations.members, { query: { search: "kim" } });
  await boss.call(organizations.updateMember, { member: items[0]!.id, body: { suspended: true } });
  expect(await code(mine.call(projects.list))).toBe("not_allowed");
  const again = await ask(app, { grant_type: "refresh_token", refresh_token: body.refresh_token! });
  expect(again.body.error).toBe("invalid_grant");
});

test("a code works once, for the program, address and key it was made for", async () => {
  const [app, other] = [await register(["project.read"]), await register(["project.read"])];
  const right = await allow(boss, app);
  for (const change of [{ code_verifier: "wrong" }, { redirect_uri: `${back}/more` }, { code: "hzc_wrong" }]) {
    const form = await allow(boss, app);
    expect((await ask(app, { ...form, ...change })).body.error).toBe("invalid_grant");
    // A wrong guess ended it.
    if (!("code" in change)) expect((await ask(app, form)).body.error).toBe("invalid_grant");
  }
  expect((await ask(other, await allow(boss, app))).body.error).toBe("invalid_grant");
  expect((await ask({ ...app, clientSecret: "hzs_wrong" }, right)).body.error).toBe("invalid_client");
  expect((await ask(app, right)).status).toBe(200);
  expect((await ask(app, right)).body.error).toBe("invalid_grant");
  const look = (query: Record<string, string>) =>
    boss.call(oauthApps.look, {
      query: {
        client_id: app.id,
        redirect_uri: back,
        response_type: "code",
        code_challenge: proof().challenge,
        code_challenge_method: "S256",
        ...query,
      } as never,
    });
  expect(await look({})).toMatchObject({ returnsTo: "tool.example", scopes: [{ action: "project.read" }] });
  expect(await code(look({ redirect_uri: "https://evil.example/back" }))).toBe("invalid_request");
  expect(await code(look({ scope: "secrets.read" }))).toBe("invalid_request");
  expect(await code(look({ code_challenge_method: "plain" }))).toBe("invalid_request");
  // Only a person in the dashboard allows programs, not a token.
  const { body } = await ask(app, await allow(boss, app));
  expect(["not_allowed", "not_signed_in"]).toContain(await code(allow(as(body.access_token!), app)));
});

test("an old refresh token that comes back ends the whole chain", async () => {
  const app = await register(["project.read", "secrets.list"]);
  const first = (await ask(app, await allow(boss, app))).body;
  const refresh = (token: string, more = {}) =>
    ask(app, { grant_type: "refresh_token", refresh_token: token, ...more });
  const second = (await refresh(first.refresh_token!)).body;
  await as(second.access_token!).call(projects.list);
  const wider = (await refresh(second.refresh_token!, { scope: "project.read secrets.read organization.manage" })).body;
  expect(wider.scope).toBe("project.read");
  expect((await refresh(first.refresh_token!)).body.error).toBe("invalid_grant");
  expect((await refresh(wider.refresh_token!)).body.error).toBe("invalid_grant");
  for (const { access_token } of [first, second, wider])
    expect(await code(as(access_token!).call(projects.list))).toBe("not_signed_in");
  // Neither a refresh token nor a client secret opens the API.
  const fresh = (await ask(app, await allow(boss, app))).body;
  for (const token of [fresh.refresh_token!, app.clientSecret])
    expect(await code(as(token).call(projects.list))).toBe("not_signed_in");
  // Fewer scopes reach the tokens that are out there, and without the program they end.
  await boss.call(oauthApps.update, { app: app.id, body: { scopes: ["secrets.list"] } });
  expect((await as(fresh.access_token!).call(projects.list)).items).toEqual([]);
  await boss.call(oauthApps.delete, { app: app.id });
  expect(await code(as(fresh.access_token!).call(projects.list))).toBe("not_signed_in");
});

test("an exchanged token is smaller, ends with the one it came from, and needs permission", async () => {
  const app = await register(["project.read", "secrets.list", "secrets.read"], { mayExchange: true });
  const { token, id } = await boss.call(tokens.create, { body: { name: "Mine", days: 30 } });
  const form = (subject: string, scope: string) => ({
    grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
    subject_token_type: "urn:ietf:params:oauth:token-type:access_token",
    subject_token: subject,
    scope,
  });
  const small = (await ask(app, form(token, "project.read secrets.list"))).body;
  expect(small.scope).toBe("project.read secrets.list");
  await as(small.access_token!).call(projects.list);
  // Without the right to read them, the values are left out of the list.
  expect((await read(small.access_token!, "shop")).items.map((s) => [s.name, s.value])).toEqual([["KEY", null]]);
  // Exchanging it again cannot bring back what was taken away.
  const again = (await ask(app, form(small.access_token!, "project.read secrets.read"))).body;
  expect(again.scope).toBe("project.read");
  expect((await ask(app, form(token, "organization.manage"))).body.error).toBe("invalid_scope");
  expect((await ask(app, form("hzp_wrong", "project.read"))).body.error).toBe("invalid_grant");
  const plain = await register(["project.read"]);
  expect((await ask(plain, form(token, "project.read"))).body.error).toBe("unauthorized_client");
  await boss.call(tokens.revoke, { token: id });
  for (const { access_token } of [small, again])
    expect(await code(as(access_token!).call(projects.list))).toBe("not_signed_in");
  expect((await ask(app, form(again.access_token!, "project.read"))).body.error).toBe("invalid_grant");
});

test("cutting rules down never allows anything new, for any rules and any scopes", () => {
  const actions = [...Object.keys(projectActions), ...Object.keys(organizationActions)];
  const pick = <T>(list: T[]) => list[Math.floor(Math.random() * list.length)]!;
  const some = () => Array.from({ length: 1 + Math.floor(Math.random() * 4) }, () => pick(actions));
  const wild = () => pick(["*", "secrets.*", "project.*", ...some()]);
  for (let round = 0; round < 2000; round++) {
    const rules: Rule[] = Array.from({ length: 1 + Math.floor(Math.random() * 4) }, () => ({
      effect: pick(["allow", "allow", "deny"] as const),
      actions: [wild(), wild()],
      ...(Math.random() < 0.5 && { environments: [pick(["dev", "prod"])] }),
    }));
    const scopes = some();
    const less = narrowed(rules, scopes);
    for (const action of actions)
      for (const environment of ["dev", "prod"]) {
        const before = can(rules, action as "secrets.read", { environment });
        const after = can(less, action as "secrets.read", { environment });
        if (after !== (before && scopes.includes(action)))
          throw new Error(JSON.stringify({ rules, scopes, action, environment, before, after }));
      }
  }
});
