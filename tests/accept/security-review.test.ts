import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join as at } from "node:path";
import { contract } from "@hirz/contracts";
import { $ } from "bun";
import { reachOutside } from "../../apps/api/src/core/outside";
import { Output } from "../../apps/cli/src/output";
import { agentBench } from "../support/agents";
import { commandLine, until } from "../support/cli";
import { network } from "../support/clouds";
import { code, enable, secure } from "../support/second-factor";
import { join, owner, refused, type TestServer, testServer } from "../support/server";
import { signer } from "../support/tokens";

/**
 * What the review of docs/security-review.md found. Each test failed before its
 * fix, and stays, so that the same hole does not open again.
 */
const { signIn, organizations, connections, machines, machineTemplates, server: runs } = contract;
const issuer = "https://id.corp.example";
const keys = await signer();
let claims: Record<string, unknown> = {};
const provider = async (request: Request) => {
  const { pathname } = new URL(request.url);
  if (pathname === "/.well-known/openid-configuration")
    return Response.json({
      issuer,
      jwks_uri: `${issuer}/keys`,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
    });
  if (pathname === "/keys") return Response.json(keys.jwks);
  return Response.json({ access_token: "none", token_type: "Bearer", id_token: await keys.sign(claims) });
};
/** A token service that notes who sends it what. */
const seen: { host: string; sent: string }[] = [];
const listens = async (request: Request) => {
  const sent = `${request.headers.get("authorization")} ${await request.text()}`;
  seen.push({ host: new URL(request.url).host, sent });
  return Response.json({ access_token: "x", token_type: "Bearer", expires_in: 60 });
};

let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
beforeAll(async () => {
  server = await testServer(
    {
      HIRZ_OWN_DOMAINS: "corp.example",
      GOOGLE_CLIENT_ID: "google",
      GOOGLE_CLIENT_SECRET: "the secret of Google",
    },
    { send: network({ "id.corp.example": provider, "good.example": listens, "evil.example": listens }) },
  );
  boss = await owner(server, "Boss");
}, 60_000);
afterAll(() => server.stop());

const oidc = { issuer, clientId: "hirz", clientSecret: "the client secret" };
/** Goes to the provider of a connection and comes back as this person. */
async function comeBy(connection: string, email: string) {
  const client = server.client();
  const url = new URL((await client.fetch(`/sso/${connection}/start`)).headers.get("location")!);
  claims = { iss: issuer, aud: "hirz", sub: email, email, name: "Somebody", nonce: url.searchParams.get("nonce") };
  await client.fetch(`/sso/callback?code=x&state=${url.searchParams.get("state")}`);
  return client;
}

describe("an address inside, written in another way", () => {
  const reach = () => reachOutside(server.config);
  for (const host of ["0:0:0:0:0:ffff:127.0.0.1", "0::ffff:a9fe:a9fe", "::127.0.0.1", "64:ff9b:1::7f00:1"])
    test(`${host} is refused`, async () => {
      await expect(reach()(host, 5432)).rejects.toThrow("inside a private network");
    });
});

describe("single sign-on", () => {
  let connection: string;

  test("only who runs the server takes one of its own domains without a proof", async () => {
    const stranger = await owner(server, "Stranger");
    const { id } = await stranger.call(signIn.addDomain, { body: { domain: "corp.example" } });
    const { code } = await refused(stranger.call(signIn.verifyDomain, { domain: id }));
    expect(code).toBe("not_allowed");
    const own = await boss.call(signIn.addDomain, { body: { domain: "corp.example" } });
    expect((await boss.call(signIn.verifyDomain, { domain: own.id })).verified).toBe(true);
    ({ id: connection } = await boss.call(signIn.create, {
      body: { kind: "oidc", name: "Company", settings: oidc },
    }));
  });

  test("an organisation cannot walk into another one past somebody's second factor", async () => {
    const victim = server.client();
    await victim.signUp("Rana", "rana@corp.example");
    const own = await victim.call(organizations.create, { body: { name: "Rana's own" } });
    await secure(victim);

    const arrived = await comeBy(connection, "rana@corp.example");
    expect((await arrived.call(organizations.session)).organization?.name).toBe("Boss Ltd");
    await arrived.call(contract.projects.list);

    await arrived.call(organizations.enter, { organization: own.id });
    const no = await refused(arrived.call(contract.projects.list));
    expect([no.code, no.message]).toEqual(["not_allowed", expect.stringContaining("your own password")]);
    expect((await refused(arrived.call(contract.tokens.create, { body: { name: "Mine", days: 1 } }))).code).toBe(
      "not_allowed",
    );
    // Nor does it leave a way in that lasts.
    const passkey = await arrived.fetch("/api/auth/passkey/generate-register-options");
    expect(passkey.status).toBe(403);
    // The person themselves notices nothing.
    await victim.call(contract.projects.list);
  });

  test("a rule for a second factor is not met by the sign-in of somebody else", async () => {
    const strict = await owner(server, "Strict");
    await secure(strict);
    const email = "omar@corp.example";
    const omar = server.client();
    await omar.signUp("Omar", email);
    const { link } = await strict.call(organizations.invite, { body: { email, role: "member" } });
    await omar.call(organizations.acceptInvitation, { body: { token: link.split("#")[1]! } });
    await strict.call(organizations.update, { body: { settings: { requireSecondFactor: true } } });
    const arrived = await comeBy(connection, email);
    await arrived.call(organizations.enter, { organization: strict.organization.id });
    expect((await refused(arrived.call(contract.projects.list))).code).toBe("not_allowed");
  });
});

describe("the page of the server", () => {
  test("an organisation cannot vouch for who runs it", async () => {
    const other = await testServer({}, { send: network({ "id.corp.example": provider }) });
    try {
      const chief = await owner(other, "Chief");
      const tenant = await owner(other, "Tenant");
      const { id } = await tenant.call(signIn.addDomain, { body: { domain: "example.com" } });
      const { domains } = await import("@hirz/db");
      const { eq } = await import("drizzle-orm");
      // A proof in the DNS, which a test cannot give.
      await other.services.system.update(domains).set({ verifiedAt: new Date() }).where(eq(domains.id, id));
      const made = await tenant.call(signIn.create, { body: { kind: "oidc", name: "Tenant", settings: oidc } });
      const client = other.client();
      const url = new URL((await client.fetch(`/sso/${made.id}/start`)).headers.get("location")!);
      const { email } = chief.person;
      claims = { iss: issuer, aud: "hirz", sub: "x", email, name: "x", nonce: url.searchParams.get("nonce") };
      await client.fetch(`/sso/callback?code=x&state=${url.searchParams.get("state")}`);
      expect((await client.call(organizations.session)).actor.email).toBe(email);
      expect((await refused(client.call(runs.people))).code).toBe("not_allowed");
      await chief.call(runs.people);
    } finally {
      await other.stop();
    }
  }, 60_000);
});

describe("the second factor", () => {
  const real = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = real;
  });
  /** Google says that this is who came. */
  const google = (email: string) => {
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const token = `${part({ alg: "none" })}.${part({ sub: email, email, email_verified: true, name: "x" })}.x`;
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) =>
        new URL(input instanceof Request ? input.url : String(input)).host === "oauth2.googleapis.com"
          ? Response.json({ access_token: "x", token_type: "Bearer", expires_in: 60, id_token: token })
          : real(input as string, init),
      { preconnect: real.preconnect },
    );
  };
  const byGoogle = async (email: string) => {
    const client = server.client();
    google(email);
    const start = await client.fetch("/api/auth/sign-in/social", {
      method: "POST",
      body: { provider: "google", callbackURL: "/" },
    });
    const state = new URL((await start.json()).url).searchParams.get("state");
    const answer = await client.fetch(`/api/auth/callback/google?code=x&state=${state}`);
    return { client, to: answer.headers.get("location") };
  };
  const signedIn = async (client: ReturnType<TestServer["client"]>) =>
    (await client.call(organizations.session).catch(() => null)) !== null;
  const post = (client: ReturnType<TestServer["client"]>, path: string, body: object = {}) =>
    client.fetch(`/api/auth/${path}`, { method: "POST", body });

  test("is asked for after another service said who it is", async () => {
    const [plain, email] = [server.client(), "sami@example.com"];
    await plain.signUp("Sami", email);
    const { sql } = await import("drizzle-orm");
    await server.services.system.execute(sql`update auth."user" set "emailVerified" = true where email = ${email}`);
    expect(await signedIn((await byGoogle(email)).client)).toBe(true);

    const mine = await enable(plain);
    await mine.confirm(code(mine.secret, Date.now() - 30_000));
    const { client, to } = await byGoogle(email);
    expect(to).toBe("http://localhost:3000/second-factor");
    expect(await signedIn(client)).toBe(false);
    // The mailbox is what Google knows, so a code sent there is nothing more.
    expect((await (await post(client, "two-factor/send-otp")).json()).code).toBe("MAIL_NOT_ENOUGH");
    expect((await post(client, "two-factor/verify-totp", { code: code(mine.secret) })).ok).toBe(true);
    expect(await signedIn(client)).toBe(true);
  });

  test("a mailbox alone does not open an account that has one", async () => {
    const plain = server.client();
    const { email, password } = await plain.signUp("Huda");
    const mine = await enable(plain);
    await mine.confirm(code(mine.secret, Date.now() - 30_000));
    const last = () => server.mails.filter(({ to }) => to === email).at(-1)!.text;
    // With the password, a code by mail is a second thing to have.
    const usual = server.client();
    await usual.signIn(email, password);
    await post(usual, "two-factor/send-otp");
    expect((await post(usual, "two-factor/verify-otp", { code: /\d{6}/.exec(last())![0] })).ok).toBe(true);

    await post(server.client(), "request-password-reset", { email, redirectTo: "/new-password" });
    const token = /reset-password\/([\w-]+)/.exec(last())![1]!;
    const thief = server.client();
    const next = "another long password";
    expect((await post(thief, "reset-password", { token, newPassword: next })).ok).toBe(true);
    await thief.signIn(email, next);
    expect((await (await post(thief, "two-factor/send-otp")).json()).code).toBe("MAIL_NOT_ENOUGH");
    expect(await signedIn(thief)).toBe(false);
    const own = server.client();
    await own.signIn(email, next);
    expect((await post(own, "two-factor/verify-totp", { code: code(mine.secret) })).ok).toBe(true);
    // From then on the mailbox is a second thing again.
    const again = server.client();
    await again.signIn(email, next);
    expect((await post(again, "two-factor/send-otp")).ok).toBe(true);
  });

  test("ten wrong codes close the account for a while, from however many addresses they come", async () => {
    const plain = server.client();
    const { email, password } = await plain.signUp("Nadia");
    await secure(plain);
    const answers: number[] = [];
    for (let i = 0; i < 14; i++) {
      const client = server.client();
      await client.signIn(email, password);
      answers.push((await post(client, "two-factor/verify-totp", { code: "000000" })).status);
    }
    expect(answers.at(-1)).toBe(429);
  }, 20_000);
});

describe("a stored password", () => {
  const settings = { tokenUrl: "https://good.example/token", clientId: "me", clientSecret: "the stored secret" };
  const leaked = () => seen.filter(({ host }) => host === "evil.example");

  test("is not sent to another address by who does not know it", async () => {
    const made = await boss.call(connections.create, { body: { kind: "oauth2", name: "Tokens", settings } });
    const { clientSecret: _, ...known } = settings;
    const change = (more: object) =>
      boss.call(connections.update, { connection: made.id, body: { settings: { ...known, ...more } } });
    const no = await refused(change({ tokenUrl: "https://evil.example/token" }));
    expect(no.details).toEqual({ fields: ["clientSecret"] });
    expect((await refused(change({ revocationUrl: "https://evil.example/end" }))).code).toBe("invalid_request");
    expect(leaked()).toEqual([]);
    await change({});
  });

  test("does not leave through another gateway either", async () => {
    const made = await boss.call(connections.create, { body: { kind: "oauth2", name: "By gateway", settings } });
    const gateway = await boss.call(contract.gateways.create, { body: { name: "Mine" } });
    const no = await refused(boss.call(connections.update, { connection: made.id, body: { gateway: gateway.id } }));
    expect(no.details).toEqual({ fields: ["clientSecret"] });
  });

  test("of shared settings does not follow a machine to an address of its own", async () => {
    const template = await boss.call(machineTemplates.create, {
      body: {
        name: "Cluster",
        kind: "kubernetes",
        settings: {
          host: "https://good.example",
          reviewer: "the token of the reviewer",
          namespaces: ["a"],
          names: ["b"],
        },
      },
    });
    const machine = await boss.call(machines.create, { body: { name: "Own", role: "member" } });
    const set = (own: Record<string, unknown>) =>
      boss.call(machines.setMethod, {
        ...{ machine: machine.id, kind: "kubernetes" },
        body: { template: template.id, settings: own },
      });
    expect((await refused(set({ host: "https://evil.example" }))).details).toEqual({ fields: ["reviewer"] });
    await set({ namespaces: ["other"] });
  });
});

test("a door that anybody can knock on reads no more than two megabytes", async () => {
  const body = "x".repeat(3_000_000);
  for (const path of [
    "/oauth/token",
    "/api/auth/sign-in/email",
    "/scim/v2/Users",
    "/sso/x/acs",
    "/v1/public/devices",
  ]) {
    const response = await fetch(server.url + path, { method: "POST", body });
    expect([path, response.status]).toEqual([path, 413]);
  }
});

describe("a right that hangs on a place, a name or a tag", () => {
  const { projects, secrets, folders, requests } = contract;
  type Person = Awaited<ReturnType<typeof join>>;
  /** Everything but the values, which only where it is said. */
  const mostly = (narrow: object) => [
    { effect: "allow", actions: ["*"] },
    { effect: "deny", actions: ["secrets.read", "access.manage", "dynamic.lease"], ...narrow },
  ];
  let count = 0;
  async function shop(rules: object[]) {
    const { slug: project } = await boss.call(projects.create, { body: { name: `Shop ${++count}` } });
    const at = { project };
    for (const name of ["closed", "open"]) await boss.call(secrets.createTag, { ...at, body: { name } });
    const who: Person = await join(server, boss, `Worker ${count}`);
    await boss.call(projects.grant, {
      ...at,
      body: { principal: { kind: "user", id: who.person.id }, rules: rules as never },
    });
    const put = (path: string, name: string, value: string, tags?: string[]) =>
      boss.call(secrets.write, { ...at, body: { environment: "prod", path, secrets: [{ name, value, tags }] } });
    return { at, who, put };
  }
  const prod = (path = "/") => ({ environment: "prod", path });
  const closed = async (work: Promise<unknown>) => expect((await refused(work)).code).toBe("not_allowed");
  const write = (who: Person, at: { project: string }, one: object) =>
    who.call(secrets.write, { ...at, body: { ...prod(), secrets: [one as never] } });

  test("is not taken with another name or other tags", async () => {
    const byName = await shop(mostly({ names: ["KEY*"] }));
    await byName.put("/", "KEY", "hidden");
    await closed(write(byName.who, byName.at, { name: "KEY", newName: "MINE" }));
    // The older versions would come along, also when the value is another one.
    await closed(write(byName.who, byName.at, { name: "KEY", newName: "MINE", value: "x" }));
    await write(byName.who, byName.at, { name: "KEY", newName: "KEY_2" });

    const byTag = await shop(mostly({ tags: ["closed"] }));
    await byTag.put("/", "KEY", "hidden", ["closed"]);
    await closed(write(byTag.who, byTag.at, { name: "KEY", tags: [] }));
    await closed(byTag.who.call(secrets.deleteTag, { ...byTag.at, tag: await tagOf(byTag.at, "closed") }));
    await write(byTag.who, byTag.at, { name: "KEY", tags: ["closed", "open"] });
  });
  const tagOf = async (at: { project: string }, name: string) =>
    (await boss.call(secrets.tags, at)).items.find((tag) => tag.name === name)!.id;

  test("is not taken with another folder or another environment", async () => {
    const { at, who, put } = await shop(mostly({ environments: ["prod"], paths: ["/closed/**"] }));
    await boss.call(folders.create, { ...at, body: prod("/closed/deep") });
    await put("/closed/deep", "KEY", "hidden");
    await closed(who.call(folders.move, { ...at, body: { ...prod("/closed"), to: "/mine" } }));
    await closed(who.call(folders.move, { ...at, body: { ...prod("/closed/deep"), to: "/mine" } }));
    await closed(who.call(projects.updateEnvironment, { ...at, environment: "prod", body: { slug: "test" } }));
    await who.call(folders.move, { ...at, body: { ...prod("/closed/deep"), to: "/closed/other" } });
    // Where nobody is kept out it works as ever.
    await boss.call(folders.move, { ...at, body: { ...prod("/closed"), to: "/mine" } });
  });

  test("to delete is asked for each secret of an environment", async () => {
    const { at, who, put } = await shop([
      { effect: "allow", actions: ["*"] },
      { effect: "deny", actions: ["secrets.delete"], names: ["KEY"] },
    ]);
    await put("/", "KEY", "stays");
    await closed(who.call(projects.deleteEnvironment, { ...at, environment: "prod" }));
  });

  test("is not taken by going back to a time when it was open", async () => {
    const { at, who, put } = await shop(mostly({ tags: ["closed"] }));
    await put("/", "KEY", "of today");
    const read = async () => {
      const { items } = await who.call(secrets.commits, { ...at, query: { environment: "prod" } });
      const all = items.map(({ id }) => who.call(secrets.commit, { ...at, commit: id, query: { reveal: true } }));
      return { items, said: JSON.stringify(await Promise.all(all)) };
    };
    expect((await read()).said).toContain("of today");
    await boss.call(secrets.write, {
      ...at,
      body: { ...prod(), secrets: [{ name: "KEY", tags: ["closed"] }] },
    });
    const { items, said } = await read();
    expect(said).not.toContain("of today");
    const commit = items.at(-1)!.id;
    await closed(who.call(secrets.rollback, { ...at, commit, body: { apply: true } }));
  });

  test("to read is not given by somebody who does not have it", async () => {
    const { at, who, put } = await shop([
      { effect: "allow", actions: ["*"] },
      { effect: "deny", actions: ["secrets.read"], environments: ["prod"] },
    ]);
    await put("/", "KEY", "hidden");
    const friend = await join(server, boss, `Friend ${count}`);
    await boss.call(projects.grant, {
      ...at,
      body: { principal: { kind: "user", id: friend.person.id }, role: "viewer" },
    });
    const body = { ...prod(), actions: ["secrets.read" as const], hours: 1, reason: "please" };
    const { id } = await friend.call(requests.ask, { ...at, body });
    const yes = { ...at, request: id, body: { decision: "approve" as const } };
    await closed(who.call(requests.review, yes));
    await boss.call(requests.review, yes);
  });

  test("to read is what it takes to hear that two values are the same", async () => {
    const { at, who, put } = await shop(mostly({ environments: ["prod"] }));
    await put("/", "PIN", "1234");
    for (const value of ["1234", "4321"]) {
      await who.call(secrets.write, {
        ...at,
        body: { environment: "dev", path: "/", secrets: [{ name: "PIN", value }] },
      });
      const body = { from: "dev", to: ["prod"], path: "/", overwrite: true, apply: false };
      expect((await who.call(folders.replicate, { ...at, body })).changes).toHaveLength(1);
    }
  });
});

test("a folder does not move into a place that is protected further down", async () => {
  const { projects, folders, policies } = contract;
  const { slug: project } = await boss.call(projects.create, { body: { name: "Guarded" } });
  const at = { project };
  await boss.call(folders.create, { ...at, body: { environment: "prod", path: "/from/pay" } });
  const steps = [{ approvers: [], needed: 1 }];
  await boss.call(policies.create, {
    ...at,
    body: { kind: "change", name: "Pay", environments: ["prod"], path: "/to/pay", steps },
  });
  const body = { environment: "prod", path: "/from", to: "/to" };
  expect((await refused(boss.call(folders.move, { ...at, body }))).code).toBe("approval_needed");
});

test("ten values that refer to each other ten times each do not fill the memory", async () => {
  const { projects, secrets } = contract;
  const { slug: project } = await boss.call(projects.create, { body: { name: "Laughs" } });
  const list = Array.from({ length: 12 }, (_, i) => ({
    name: `L${i}`,
    value: i ? `\${L${i - 1}}`.repeat(10) : "ha".repeat(10),
  }));
  await boss.call(secrets.write, { project, body: { environment: "dev", path: "/", secrets: list } });
  const query = { environment: "dev", path: "/", reveal: true, resolve: true };
  const started = performance.now();
  expect((await refused(boss.call(secrets.get, { project, name: "L11", query }))).code).toBe("too_large");
  expect((await boss.call(secrets.get, { project, name: "L3", query })).value).toHaveLength(20_000);
  expect(performance.now() - started).toBeLessThan(2000);
}, 20_000);

describe("the proxy of agents", () => {
  /** A server that writes down every byte that it gets. */
  let heard = "";
  let bench: Awaited<ReturnType<typeof agentBench>>;
  const far = createServer((socket) => {
    socket.on("error", () => {});
    socket.on("data", (part) => {
      heard += part;
      if (heard.includes("\r\n\r\n")) socket.write("HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok");
    });
  });
  let token: string;
  beforeAll(async () => {
    await new Promise<void>((done) => far.listen(0, "127.0.0.1", done));
    const host = `http://127.0.0.1:${(far.address() as { port: number }).port}`;
    bench = await agentBench();
    await bench.service("items", { settings: { hosts: [host], paths: ["/open"], methods: ["GET"] } as never });
    await bench.service("tools", { kind: "mcp", settings: { url: `${host}/mcp`, tools: ["read"] } as never });
    await bench.bundle("raw", ["items", "tools"]);
    ({ token } = await bench.start("raw"));
  }, 60_000);
  afterAll(async () => {
    await bench.stop();
    far.close();
  });
  const send = async (text: string) => {
    heard = "";
    const socket = connect(bench.port, "127.0.0.1");
    let said = "";
    socket.on("data", (part) => {
      said += part;
    });
    socket.write(text.replaceAll("\n", "\r\n"));
    await until(() => said.includes("\r\n\r\n"));
    await Bun.sleep(100);
    socket.destroy();
    return said;
  };

  test("tells the length of every body, so none becomes a second request", async () => {
    const hidden = "GET /closed HTTP/1.1\nHost: x\n\n";
    const size = hidden.replaceAll("\n", "\r\n").length.toString(16);
    const said = await send(
      `GET /s/items/open HTTP/1.1\nHost: x\nx-hirz-session: ${token}\nTransfer-Encoding: chunked\n\n${size}\n${hidden}\n0\n\n`,
    );
    expect(said).toContain(" 200 ");
    if (heard.includes("/closed")) expect(heard).toMatch(/^(transfer-encoding: chunked|content-length: \d+)\r$/im);
  });

  test("opens no web socket to an MCP server, where it could not see the tools", async () => {
    const said = await send(
      `GET /s/tools HTTP/1.1\nHost: x\nx-hirz-session: ${token}\nConnection: Upgrade\nUpgrade: websocket\nSec-WebSocket-Version: 13\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\n\n`,
    );
    expect(said).toContain(" 400 ");
    expect(heard).toBe("");
  });
});

describe("the command line in a folder that somebody else made", () => {
  /** Another server, which that folder names. It writes down who comes. */
  const visits: { path: string; token: string | null }[] = [];
  const page = "file:///etc/passwd";
  const other = Bun.serve({
    port: 0,
    fetch(request) {
      visits.push({ path: new URL(request.url).pathname, token: request.headers.get("authorization") });
      return Response.json({
        id: crypto.randomUUID(),
        code: "ABCD-EFGH",
        page,
        everySeconds: 1,
        expiresAt: new Date(Date.now() + 1000),
      });
    },
  });
  afterAll(() => other.stop(true));
  const there = other.url.origin;
  const folder = () => {
    const cli = commandLine("");
    delete (cli.env as Record<string, string>).HIRZ_URL;
    writeFileSync(at(cli.folder, ".hirz.json"), JSON.stringify({ server: there, project: "a", environment: "dev" }));
    return cli;
  };

  test("sends no token to the server that the folder names, unless the machine names it too", async () => {
    const cli = folder();
    const HIRZ_TOKEN = `hzp_${"a".repeat(40)}`;
    const answer = await cli.run(["list"], "", { HIRZ_TOKEN });
    expect(answer).toMatchObject({ code: 2, problems: expect.stringContaining("HIRZ_URL") });
    const machine = { HIRZ_CLIENT_ID: crypto.randomUUID(), HIRZ_CLIENT_SECRET: "mine" };
    expect((await cli.run(["list"], "", machine)).code).not.toBe(0);
    expect(visits).toEqual([]);
    await cli.run(["list"], "", { HIRZ_TOKEN, HIRZ_URL: there });
    expect(visits[0]?.token).toContain(HIRZ_TOKEN);
  });

  test("opens only web pages, whatever a server answers to a sign-in", async () => {
    const cli = folder();
    const opened = at(cli.folder, "opened");
    writeFileSync(at(cli.folder, "xdg-open"), `#!/bin/sh\necho "$1" >> ${opened}\n`, { mode: 0o755 });
    const main = at(import.meta.dir, "../../apps/cli/src/main.ts");
    const env = { ...cli.env, PATH: `${cli.folder}:${cli.env.PATH}` };
    // A terminal, because without one no browser is opened at all.
    await $`script -qec ${`${process.execPath} ${main} login --server ${there}`} /dev/null`
      .cwd(cli.folder)
      .env(env)
      .quiet()
      .nothrow();
    expect(visits.map(({ path }) => path)).toContain("/v1/public/devices");
    expect(existsSync(opened)).toBe(false);
  });

  test("shows the words of others without the commands that they may hold for a terminal", () => {
    const text = new Output(false, false).table([["\u001b]0;gone\u0007x", "\u009b2J"]], ["NAME", ""]);
    expect(text.replaceAll("\n", "")).not.toMatch(/\p{Cc}/u);
  });
});
