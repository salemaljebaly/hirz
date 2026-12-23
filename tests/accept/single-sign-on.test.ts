import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { sql } from "drizzle-orm";
import { network, type Route } from "../support/clouds";
import { directory, keycloak } from "../support/emulators";
import { type Client, join, owner, refused, type TestServer, testServer } from "../support/server";
import { broken, signer } from "../support/tokens";

const { signIn, groups, organizations, audit } = contract;
const site = "http://localhost:3000";
const issuer = "https://id.corp.example";
const keys = await signer();
const stranger = await signer();
let claims: Record<string, unknown> = {};
let make: (claims: Record<string, unknown>) => Promise<string> = (c) => keys.sign(c);
/** A provider that says whatever the test wants. */
const provider: Route = async (request) => {
  const { pathname } = new URL(request.url);
  if (pathname === "/.well-known/openid-configuration")
    return Response.json({
      issuer,
      jwks_uri: `${issuer}/keys`,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
    });
  if (pathname === "/keys") return Response.json(keys.jwks);
  return Response.json({ access_token: "none", token_type: "Bearer", id_token: await make(claims) });
};

let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
beforeAll(async () => {
  server = await testServer(
    { HIRZ_ALLOW_PRIVATE_TARGETS: "true", HIRZ_OWN_DOMAINS: "corp.example, other.example" },
    { send: network({ "id.corp.example": provider }) },
  );
  boss = await owner(server, "Boss");
  const { id } = await boss.call(signIn.addDomain, { body: { domain: "corp.example" } });
  await boss.call(signIn.verifyDomain, { domain: id });
}, 60_000);
afterAll(() => server.stop());

const code = async (work: Promise<unknown>) => (await refused(work)).code;
const here = (location: string) => location.replace(site, "");
const start = async (client: Client, connection: string, next = "/projects") =>
  (await client.fetch(`/sso/${connection}/start?next=${encodeURIComponent(next)}`)).headers.get("location")!;
const problem = `${site}/sign-in?problem=sso`;
const lastReason = async () => {
  const { items } = await boss.call(audit.list, { query: { action: "signIn.enter", outcome: "refused", limit: 1 } });
  return items[0]?.details.reason as string;
};
const me = async (client: Client) => (await client.call(organizations.session, {})).actor;

describe("OIDC", () => {
  let connection: string;
  beforeAll(async () => {
    const settings = { issuer, clientId: "hirz", clientSecret: "the client secret" };
    ({ id: connection } = await boss.call(signIn.create, { body: { kind: "oidc", name: "Company", settings } }));
  });
  beforeEach(() => {
    make = (c) => keys.sign(c);
  });
  /** Goes to the provider and back, with `more` in the identity token. */
  async function go(more: Record<string, unknown> = {}, client = server.client()) {
    const url = new URL(await start(client, connection));
    claims = {
      iss: issuer,
      aud: "hirz",
      sub: "u-1",
      email: "rana@corp.example",
      name: "Rana",
      nonce: url.searchParams.get("nonce"),
      ...more,
    };
    const answer = await client.fetch(`/sso/callback?code=x&state=${url.searchParams.get("state")}`);
    return { client, url, location: answer.headers.get("location")! };
  }

  test("a new person of a verified domain comes in and is a member", async () => {
    const { client, location } = await go();
    expect(location).toBe(`${site}/projects`);
    expect(await me(client)).toMatchObject({
      kind: "user",
      name: "Rana",
      email: "rana@corp.example",
      secondFactor: true,
    });
    expect((await client.call(organizations.session, {})).organization?.id).toBe(boss.organization.id);
    // The second time it is the same person, also when the email changed there.
    const again = await go({ email: "rana.new@corp.example" });
    expect((await me(again.client)).id).toBe((await me(client)).id);
  });

  const wrong: [string, () => Record<string, unknown> | undefined, RegExp][] = [
    ["wrong issuer", () => ({ iss: "https://elsewhere.example" }), /iss/],
    ["wrong audience", () => ({ aud: "another-program" }), /aud/],
    ["wrong nonce", () => ({ nonce: "from another sign-in" }), /nonce/],
    ["no nonce", () => ({ nonce: undefined }), /nonce/],
    ["a token for two programs", () => ({ aud: ["hirz", "other"], azp: "other" }), /others/],
    ["an email that was not verified", () => ({ email_verified: false }), /verify/],
    ["another domain", () => ({ email: "x@elsewhere.example", sub: "u-9" }), /not verified/],
    ["an expired token", () => void (make = (c) => keys.sign(c, -120)), /ended/],
    ["a wrong signature", () => void (make = async (c) => broken(await keys.sign(c))), /SIGNATURE/],
    ["the key of somebody else", () => void (make = (c) => stranger.sign(c)), /JWKS|KEY/],
    [
      "no signature at all",
      () =>
        void (make = async (c) =>
          `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(JSON.stringify({ ...c, exp: 9_999_999_999 })).toString("base64url")}.`),
      /ALG|INVALID/i,
    ],
  ];
  for (const [name, change, reason] of wrong)
    test(`${name} is refused`, async () => {
      const { client, location } = await go(change() ?? {});
      expect(location).toBe(problem);
      expect(await lastReason()).toMatch(reason);
      expect(await code(me(client))).toBe("not_signed_in");
    });

  test("an answer that another browser asked for, or that comes twice, is refused", async () => {
    const [victim, attacker] = [server.client(), server.client()];
    const url = new URL(await start(attacker, connection));
    claims = {
      iss: issuer,
      aud: "hirz",
      sub: "evil",
      email: "evil@corp.example",
      nonce: url.searchParams.get("nonce"),
    };
    const back = `/sso/callback?code=x&state=${url.searchParams.get("state")}`;
    expect((await victim.fetch(back)).headers.get("location")).toBe(problem);
    // Trying it once used it up, also for the one who asked.
    expect((await attacker.fetch(back)).headers.get("location")).toBe(problem);
    const { client, url: used } = await go();
    const again = await client.fetch(`/sso/callback?code=x&state=${used.searchParams.get("state")}`);
    expect(again.headers.get("location")).toBe(problem);
  });

  test("nobody is led to another site after signing in", async () => {
    for (const next of ["https://evil.example", "//evil.example", "/\\evil.example", "javascript:alert(1)"]) {
      const client = server.client();
      const url = new URL(await start(client, connection, next));
      claims = {
        iss: issuer,
        aud: "hirz",
        sub: "u-1",
        email: "rana@corp.example",
        nonce: url.searchParams.get("nonce"),
      };
      const answer = await client.fetch(`/sso/callback?code=x&state=${url.searchParams.get("state")}`);
      expect([next, answer.headers.get("location")]).toEqual([next, `${site}/`]);
    }
  });

  test("a sign-in never joins an existing account without a verified domain", async () => {
    // Somebody else's organisation, with a provider of its own that claims to know the boss.
    const thief = await owner(server, "Thief");
    const settings = { issuer, clientId: "hirz", clientSecret: "x" };
    const { id } = await thief.call(signIn.create, { body: { kind: "oidc", name: "Trap", settings } });
    const tryAs = async (email: string) => {
      const client = server.client();
      const url = new URL(await start(client, id));
      claims = { iss: issuer, aud: "hirz", sub: "me", email, nonce: url.searchParams.get("nonce") };
      return (await client.fetch(`/sso/callback?code=x&state=${url.searchParams.get("state")}`)).headers.get(
        "location",
      );
    };
    expect(await tryAs(boss.person.email)).toBe(problem);
    expect(await tryAs("rana@corp.example")).toBe(problem);
    // Typing the domain in is not proving it, and a domain has one owner.
    const { id: domain } = await thief.call(signIn.addDomain, { body: { domain: "corp.example" } });
    expect(await tryAs("rana@corp.example")).toBe(problem);
    expect(await code(thief.call(signIn.verifyDomain, { domain }))).toBe("not_allowed");
    // Not even who could prove it takes it a second time.
    const again = server.client();
    await again.signIn(boss.person.email, boss.person.password);
    await again.call(organizations.create, { body: { name: "Second" } });
    const second = await again.call(signIn.addDomain, { body: { domain: "corp.example" } });
    expect(await code(again.call(signIn.verifyDomain, { domain: second.id }))).toBe("in_use");
    const { id: other } = await thief.call(signIn.addDomain, { body: { domain: "unproven.invalid" } });
    expect(await code(thief.call(signIn.verifyDomain, { domain: other }))).toBe("not_allowed");
  }, 30_000);

  test("an account that exists is joined when the domain is verified", async () => {
    const person = server.client();
    const { id } = await person.signUp("Omar", "omar@corp.example");
    const { client } = await go({ sub: "u-2", email: "Omar@corp.example" });
    expect((await me(client)).id).toBe(id);
  });

  test("whoever was suspended here stays out", async () => {
    const { client } = await go({ sub: "u-3", email: "gone@corp.example" });
    const { id } = await me(client);
    const { items } = await boss.call(organizations.members, { query: { search: "gone@" } });
    await boss.call(organizations.updateMember, { member: items[0]!.id, body: { suspended: true } });
    expect((await go({ sub: "u-3", email: "gone@corp.example" })).location).toBe(problem);
    expect(items[0]!.userId).toBe(id);
  });

  test("the client secret never comes back, and a new issuer asks for it again", async () => {
    const { items } = await boss.call(signIn.connections, {});
    expect(JSON.stringify(items)).not.toContain("the client secret");
    const change = (settings: Record<string, unknown>) => boss.call(signIn.update, { connection, body: { settings } });
    expect((await change({ issuer, clientId: "hirz" })).hasSecret).toBe(true);
    expect(await code(change({ issuer: "https://evil.example", clientId: "hirz" }))).toBe("invalid_request");
  });

  test("with enforcement on, a password is refused for the domain, and an owner has a way back in", async () => {
    const chief = await join(server, boss, "Chief", "owner");
    const password = "chief has a long password";
    // Somebody of the domain with a password from before.
    const old = server.client();
    const person = await old.signUp("Old", "old@corp.example", password);
    const root = server.client();
    await root.signUp("Root", "root@corp.example", password);
    await server.database.system.execute(
      sql`insert into members (org_id, user_id, role) select ${boss.organization.id}, id::text, case when email like 'root@%' then 'owner' else 'member' end from auth."user" where email in ('old@corp.example', 'root@corp.example')`,
    );
    const { items } = await boss.call(signIn.domains, {});
    const domain = items.find((d) => d.domain === "corp.example")!.id;
    const lead = await join(server, boss, "Lead", "admin");
    expect(await code(lead.call(signIn.enforce, { domain, body: { on: true } }))).toBe("not_allowed");
    const { recoveryCodes } = await boss.call(signIn.enforce, { domain, body: { on: true } });
    expect(recoveryCodes).toHaveLength(8);
    // The open browser of before is closed, and the password does not open a new one.
    expect(await code(me(old))).toBe("not_signed_in");
    const blocked = await server.client().signIn(person.email, password);
    expect([blocked.status, (await blocked.json()).code]).toEqual([403, "SSO_NEEDED"]);
    expect(
      (
        await server.client().fetch("/api/auth/sign-up/email", {
          method: "POST",
          body: { name: "New", email: "new@corp.example", password },
        })
      ).status,
    ).toBe(403);
    // Others are not touched, and the provider still works.
    expect(await me(chief)).toBeTruthy();
    expect((await go()).location).toBe(`${site}/projects`);
    expect(await server.client().call(signIn.find, { body: { email: "x@corp.example" } })).toMatchObject({
      enforced: true,
    });
    // The last connection cannot be taken away now.
    expect(await code(boss.call(signIn.update, { connection, body: { disabled: true } }))).toBe("protected");
    // A member's code does not exist, a wrong one does nothing, and a right one works once.
    const recover = (email: string, given: string) =>
      server.client().call(signIn.recover, { body: { email, code: given } });
    expect(await code(recover("old@corp.example", recoveryCodes[0]!))).toBe("not_allowed");
    expect(await code(recover("root@corp.example", "00000-00000-00000-00000"))).toBe("not_allowed");
    await recover("root@corp.example", recoveryCodes[0]!);
    const back = server.client();
    expect((await back.signIn("root@corp.example", password)).status).toBe(200);
    expect((await me(back)).name).toBe("Root");
    expect(await code(recover("root@corp.example", recoveryCodes[0]!))).toBe("not_allowed");
    expect((await server.client().signIn(person.email, password)).status).toBe(403);
    await back.call(signIn.enforce, { domain, body: { on: false } });
    expect((await server.client().signIn(person.email, password)).status).toBe(200);
  });
});

describe("a real Keycloak and a real directory", () => {
  let cloak: Awaited<ReturnType<typeof keycloak>>;
  let people: Awaited<ReturnType<typeof directory>>;
  let team: string;
  beforeAll(async () => {
    [cloak, people] = await Promise.all([keycloak(), directory()]);
    ({ id: team } = await boss.call(groups.create, { body: { name: "Platform team" } }));
  }, 120_000);
  afterAll(async () => {
    await Promise.all([cloak?.stop(), people?.stop()]);
  });
  const inTeam = async () => (await boss.call(groups.members, { group: team })).items.map((m) => m.email);

  test("OIDC: a person signs in, and their groups follow", async () => {
    const mapper = {
      name: "groups",
      protocol: "openid-connect",
      protocolMapper: "oidc-group-membership-mapper",
      config: { "claim.name": "groups", "full.path": "false", "id.token.claim": "true" },
    };
    await cloak.admin("POST", "/company/clients", {
      clientId: "hirz",
      secret: "keycloak-client-secret",
      redirectUris: [`${site}/*`],
      protocolMappers: [mapper],
    });
    const { id } = await boss.call(signIn.create, {
      body: {
        kind: "oidc",
        name: "Keycloak",
        settings: { issuer: cloak.realm, clientId: "hirz", clientSecret: "keycloak-client-secret" },
        groups: [{ from: "platform", group: team }],
      },
    });
    const client = server.client();
    const { location } = await cloak.signIn(await start(client, id), "sami");
    expect((await client.fetch(here(location))).headers.get("location")).toBe(`${site}/projects`);
    expect(await me(client)).toMatchObject({ name: "Sami Tester", email: "sami@corp.example" });
    expect(await inTeam()).toEqual(["sami@corp.example"]);
    // Out of the group there, out of the group here at the next sign-in.
    const [sami] = await (await cloak.admin("GET", "/company/users?username=sami")).json();
    const [group] = await (await cloak.admin("GET", "/company/groups")).json();
    await cloak.admin("DELETE", `/company/users/${sami.id}/groups/${group.id}`);
    const again = server.client();
    await again.fetch(here((await cloak.signIn(await start(again, id), "sami")).location));
    expect(await inTeam()).toEqual([]);
    await cloak.admin("PUT", `/company/users/${sami.id}/groups/${group.id}`);
  }, 60_000);

  describe("SAML", () => {
    let id: string;
    let acs: string;
    beforeAll(async () => {
      const metadata = await (await fetch(`${cloak.realm}/protocol/saml/descriptor`)).text();
      const certificate = /<ds:X509Certificate>([^<]+)</.exec(metadata)![1]!;
      const settings = {
        entityId: cloak.realm,
        signInUrl: `${cloak.realm}/protocol/saml`,
        certificates: [
          `-----BEGIN CERTIFICATE-----\n${certificate.match(/.{1,64}/g)!.join("\n")}\n-----END CERTIFICATE-----`,
        ],
      };
      const made = await boss.call(signIn.create, {
        body: { kind: "saml", name: "Keycloak SAML", settings, groups: [{ from: "platform", group: team }] },
      });
      id = made.id;
      acs = made.addresses.callback;
      const attribute = (name: string, property: string) => ({
        name,
        protocol: "saml",
        protocolMapper: "saml-user-property-mapper",
        config: { "attribute.name": name, "user.attribute": property },
      });
      await cloak.admin("POST", "/company/clients", {
        clientId: made.addresses.entity,
        protocol: "saml",
        redirectUris: [acs],
        attributes: {
          "saml.assertion.signature": "true",
          "saml.server.signature": "true",
          "saml.client.signature": "false",
          "saml.force.post.binding": "true",
          saml_assertion_consumer_url_post: acs,
        },
        protocolMappers: [
          attribute("email", "email"),
          attribute("name", "firstName"),
          {
            name: "groups",
            protocol: "saml",
            protocolMapper: "saml-group-membership-mapper",
            config: { "attribute.name": "groups", "full.path": "false", single: "true" },
          },
        ],
      });
      const own = await (await server.client().fetch(new URL(made.addresses.entity).pathname)).text();
      expect(own).toContain(acs);
    });
    type Form = { SAMLResponse: string; RelayState: string };
    /** Signs in at Keycloak and holds its answer back. */
    const ask = async (client: Client) => (await cloak.signIn(await start(client, id), "lina")).form as Form;
    const send = async (client: Client, form: Form) => {
      const first = await fetch(server.url + here(acs), {
        method: "POST",
        redirect: "manual",
        // The page of the provider sends this form, so none of our cookies come along.
        headers: { origin: cloak.url, "x-forwarded-for": client.address },
        body: new URLSearchParams(form),
      });
      const location = first.headers.get("location")!;
      if (!location.includes("/sso/finish")) return location;
      return (await client.fetch(here(location))).headers.get("location")!;
    };
    const edit = (form: Form, change: (xml: string) => string): Form => ({
      ...form,
      SAMLResponse: Buffer.from(change(Buffer.from(form.SAMLResponse, "base64").toString())).toString("base64"),
    });

    test("a sign-in through a real identity server succeeds, once", async () => {
      const client = server.client();
      const form = await ask(client);
      expect(await send(client, form)).toBe(`${site}/projects`);
      expect(await me(client)).toMatchObject({ name: "Lina", email: "lina@corp.example" });
      expect(await send(client, form)).toBe(problem);
      const thief = server.client();
      expect(await send(thief, { ...form, RelayState: "" })).toBe(problem);
      expect(await code(me(thief))).toBe("not_signed_in");
    });

    const attacks: Record<string, (xml: string) => string> = {
      "an answer without signatures": (xml) => xml.replace(/<(ds|dsig):Signature[\s\S]*?<\/\1:Signature>/g, ""),
      "another name under the same signature": (xml) => xml.replaceAll("lina@corp.example", "sami@corp.example"),
      "a forged assertion in front of the signed one": (xml) => {
        const real = /<saml:Assertion[\s\S]*<\/saml:Assertion>/.exec(xml)![0];
        const forged = real
          .replace(/<(ds|dsig):Signature[\s\S]*?<\/\1:Signature>/g, "")
          .replace(/ID="[^"]+"/, 'ID="ID_forged"')
          .replaceAll("lina", "sami");
        return xml.replace(real, forged + real);
      },
      "a forged assertion that carries the signed one inside": (xml) => {
        const real = /<saml:Assertion[\s\S]*<\/saml:Assertion>/.exec(xml)![0];
        const signature = /<(ds|dsig):Signature[\s\S]*?<\/\1:Signature>/.exec(real)![0];
        const forged = real
          .replace(
            signature,
            signature.replace(/<\/(ds|dsig):Signature>$/, `<$1:Object>${real}</$1:Object></$1:Signature>`),
          )
          .replace(/ID="[^"]+"/, 'ID="ID_forged"')
          .replace(/(<saml:AttributeValue[^>]*>)lina@/, "$1sami@");
        return xml.replace(real, forged);
      },
      "a comment inside the name": (xml) =>
        xml.replaceAll("lina@corp.example", "lina@corp.example<!---->.evil.example"),
      "an entity that reads a file": (xml) =>
        `<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>${xml.replace("Lina", "&e;")}`,
      "entities that grow": (xml) =>
        `<!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;">]>${xml.replace("Lina", "&b;")}`,
    };
    for (const [name, change] of Object.entries(attacks))
      test(`${name} is refused`, async () => {
        const client = server.client();
        const form = await ask(client);
        const forged = edit(form, change);
        expect(forged.SAMLResponse).not.toBe(form.SAMLResponse);
        expect(await send(client, forged)).toBe(problem);
        expect(await code(me(client))).toBe("not_signed_in");
      });

    test("an answer to a question nobody asked, or that another browser asked, is refused", async () => {
      const [asker, other] = [server.client(), server.client()];
      expect(await send(other, await ask(asker))).toBe(problem);
      expect(await send(asker, { ...(await ask(asker)), RelayState: "made-up" })).toBe(problem);
    });
  });

  test("LDAP: people sign in with their directory password, and an empty one or a trick is refused", async () => {
    const { bindPassword, ...settings } = people.settings;
    const { id } = await boss.call(signIn.create, {
      body: {
        kind: "ldap",
        name: "Directory",
        settings: { ...settings, bindPassword, groupBase: "ou=groups,dc=example,dc=org" },
        groups: [{ from: "platform", group: team }],
      },
    });
    const enter = async (user: string, password: string) => {
      const client = server.client();
      const response = await client.fetch(`/sso/${id}/directory`, { method: "POST", body: { user, password } });
      return { client, status: response.status };
    };
    const { client, status } = await enter("sami", "sami-password-1");
    expect(status).toBe(200);
    expect(await me(client)).toMatchObject({ email: "sami@corp.example" });
    expect(await inTeam()).toContain("sami@corp.example");
    expect((await enter("lina@corp.example", "lina-password-1")).status).toBe(200);
    for (const [user, password] of [
      ["sami", ""],
      ["sami", "wrong"],
      ["*", "sami-password-1"],
      ["s*", "sami-password-1"],
      ["sami)(uid=*", "sami-password-1"],
      ["x)(|(uid=sami)(uid=sami", "sami-password-1"],
      ["", "sami-password-1"],
      ["sami\0", "sami-password-1"],
    ] as const)
      expect([user, password, (await enter(user, password)).status]).toEqual([user, password, 401]);
  });
});
