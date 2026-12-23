import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import {
  auth,
  Client as McpClient,
  type OAuthClientProvider,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { type Client, join, owner, refused, type TestServer, testServer } from "../support/server";

const canary = "planted-canary-77c1";
let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
beforeAll(async () => {
  // The server believes it is at its own address, so the sign-in of agents can be followed from start to end.
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  server = await testServer({ HIRZ_URL: `http://localhost:${port}`, HIRZ_PORT: String(port) });
  boss = await owner(server);
  await boss.call(contract.projects.create, { body: { name: "Shop" } });
  await boss.call(contract.secrets.write, {
    project: "shop",
    body: {
      environment: "dev",
      message: "First",
      secrets: [
        { name: "API_KEY", value: `${canary}-1`, comment: "From the bank" },
        { name: "URL", value: `https://\${API_KEY}@db` },
      ],
    },
  });
  await boss.call(contract.secrets.write, {
    project: "shop",
    body: { environment: "dev", secrets: [{ name: "API_KEY", value: `${canary}-2` }] },
  });
}, 60_000);
afterAll(() => server.stop());

/** An agent's program, made from the official client library. */
async function agent(token: string) {
  const client = new McpClient({ name: "test", version: "1" });
  const headers = { authorization: `Bearer ${token}` };
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers } }));
  const seen: string[] = [];
  const use = async (name: string, args: Record<string, unknown> = {}) => {
    const result = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    seen.push(JSON.stringify(result));
    return { bad: !!result.isError, ...JSON.parse(result.content[0]!.text) };
  };
  return {
    client,
    seen,
    find: (search = "") => use("hirz_find", { search }),
    read: (operation: string, input: object = {}) => use("hirz_read", { operation, input }),
    change: (operation: string, input: object = {}, confirm?: string) =>
      use("hirz_change", { operation, input, ...(confirm && { confirm }) }),
  };
}
const connected = async (who: Client = boss, rights: { values?: boolean; changes?: boolean } = {}) =>
  agent((await who.call(contract.agents.create, { body: { name: "Helper", ...rights } })).token);

test("an agent finds its way without help, and works with three tools", async () => {
  const it = await connected();
  const { tools } = await it.client.listTools();
  expect(tools.map((t) => t.name)).toEqual(["hirz_find", "hirz_read", "hirz_change"]);
  expect(it.client.getInstructions()).toContain("hirz run");
  const all = await it.find();
  expect(all.operations.length).toBeGreaterThan(30);
  const [found] = (await it.find("secrets.write")).operations;
  expect(found).toMatchObject({ use: "hirz_change", input: { required: ["project", "environment", "secrets"] } });
  expect((await it.read("projects.list")).items[0].slug).toBe("shop");
  const wrong = await it.read("secrets.list", { project: "shop", env: "dev" });
  expect(wrong.error).toMatchObject({ code: "invalid_request", details: { unknown: ["env"] } });
  await it.change("secrets.write", {
    project: "shop",
    environment: "dev",
    secrets: [{ name: "MADE", value: "by me" }],
  });
  const { items } = await boss.call(contract.secrets.commits, { project: "shop", query: { environment: "dev" } });
  expect(items[0]!.actor).toMatchObject({ kind: "agent", name: "Helper (Owner)" });
});
test("in blind mode no answer of any operation holds a value, however it is asked", async () => {
  for (const it of [await connected(), await connected(boss, { changes: false })]) {
    const { operations } = await it.find();
    const commits = (await it.read("secrets.commits", { project: "shop", environment: "dev" })).items;
    const place = {
      project: "shop",
      environment: "dev",
      name: "API_KEY",
      commit: commits[0].id,
      from: "dev",
      to: "prod",
    };
    let answered = 0;
    for (const { operation, use } of operations) {
      if (use !== "hirz_read") continue;
      const { input } = (await it.find(operation)).operations[0];
      const known = Object.fromEntries(Object.entries(place).filter(([name]) => name in input.properties));
      const plain = await it.read(operation, known);
      if (!plain.bad) answered++;
      if ("reveal" in input.properties) await it.read(operation, { ...known, reveal: true });
      if ("value" in input.properties) await it.read(operation, { ...known, value: canary });
    }
    expect(answered).toBeGreaterThan(12);
    // The names are there, so the reads did reach the secrets.
    expect(it.seen.join()).toContain("API_KEY");
    expect(it.seen.join()).not.toContain(canary);
  }
});
test("the token of a blind agent reads no value over plain HTTP either", async () => {
  const { token } = await boss.call(contract.agents.create, { body: { name: "Sly" } });
  const sly = Object.assign(server.client(), { token });
  const ask = (reveal: boolean) =>
    sly.call(contract.secrets.get, { project: "shop", name: "API_KEY", query: { environment: "dev", reveal } });
  expect((await refused(ask(true))).status).toBe(403);
  expect((await ask(false)).value).toBeNull();
  const list = await sly.call(contract.secrets.list, { project: "shop", query: { environment: "dev", reveal: true } });
  expect(JSON.stringify(list)).not.toContain(canary);
  // Neither may it make itself a better token, or a link that carries values out.
  expect((await refused(sly.call(contract.agents.create, { body: { name: "More", values: true } }))).status).toBe(403);
  expect((await refused(sly.call(contract.tokens.create, { body: { name: "More" } }))).status).toBe(403);
});
test("a person can allow values, and then only an explicit reveal shows them", async () => {
  const it = await connected(boss, { values: true });
  const input = { project: "shop", environment: "dev", name: "API_KEY" };
  expect((await it.read("secrets.get", input)).value).toBeNull();
  expect((await it.read("secrets.get", { ...input, reveal: true })).value).toBe(`${canary}-2`);
});
test("a tool never does more than the person may do, and never what is kept from agents", async () => {
  const guest = await join(server, boss, "Guest");
  const it = await connected(guest);
  expect((await it.read("projects.list")).items).toEqual([]);
  expect((await it.read("secrets.list", { project: "shop", environment: "dev" })).error.code).toBe("not_found");
  await boss.call(contract.projects.grant, {
    project: "shop",
    body: { principal: { kind: "user", id: guest.person.id }, role: "viewer" },
  });
  expect((await it.read("secrets.list", { project: "shop", environment: "dev" })).items.length).toBeGreaterThan(1);
  const write = { project: "shop", environment: "dev", secrets: [{ name: "X", value: "1" }] };
  expect((await it.change("secrets.write", write)).error.code).toBe("not_allowed");
  const strong = await connected();
  expect((await strong.change("projects.delete", { project: "shop" })).error.code).toBe("not_found");
  const looker = await connected(boss, { changes: false });
  expect((await looker.change("secrets.write", write)).error.code).toBe("not_allowed");
});
test("a big change asks twice, and the yes counts for exactly that change", async () => {
  const it = await connected();
  const input = { project: "shop", environment: "dev", names: ["MADE"] };
  const first = await it.change("secrets.delete", input);
  expect(first.error).toMatchObject({ code: "confirmation_needed", details: { confirm: expect.any(String) } });
  const { confirm } = first.error.details;
  expect((await it.change("secrets.delete", { ...input, names: ["API_KEY"] }, confirm)).error.code).toBe(
    "confirmation_needed",
  );
  const other = await connected();
  expect((await other.change("secrets.delete", input, confirm)).error.code).toBe("confirmation_needed");
  expect((await it.change("secrets.delete", input, confirm)).bad).toBe(false);
  const { items } = await boss.call(contract.secrets.list, { project: "shop", query: { environment: "dev" } });
  expect(items.map((s) => s.name)).toEqual(["API_KEY", "URL"]);
});
test("cutting an agent off stops its next call", async () => {
  const { id, token } = await boss.call(contract.agents.create, { body: { name: "Short" } });
  const it = await agent(token);
  await it.read("projects.list");
  await boss.call(contract.agents.revoke, { agent: id });
  expect(it.read("projects.list")).rejects.toThrow();
});
test("a person's own token does not open this door", async () => {
  const { token } = await boss.call(contract.tokens.create, { body: { name: "Mine" } });
  expect(agent(token)).rejects.toThrow();
});

/** The part of an agent's program that signs in. `yes` is what the person does in the browser. */
function program(yes: (url: URL) => Promise<string>) {
  const kept: Record<string, any> = {};
  let code = "";
  const provider: OAuthClientProvider = {
    redirectUrl: "http://127.0.0.1:7777/back",
    clientMetadata: { client_name: "Editor", redirect_uris: ["http://127.0.0.1:7777/back"] },
    clientInformation: () => kept.client,
    saveClientInformation: (client) => void (kept.client = client),
    tokens: () => kept.tokens,
    saveTokens: (tokens) => void (kept.tokens = tokens),
    redirectToAuthorization: async (url) => void (code = await yes(url)),
    saveCodeVerifier: (verifier) => void (kept.verifier = verifier),
    codeVerifier: () => kept.verifier,
  };
  return { provider, kept, code: () => code };
}
/** Sends what the program meant for the public address to the test server. */
const throughTest: typeof fetch = Object.assign(
  (input: string | URL | Request, init?: RequestInit) =>
    fetch(String(input instanceof Request ? input.url : input).replace(server.config.HIRZ_URL, server.url), init),
  { preconnect: fetch.preconnect },
);

test("the official client signs in by itself, after a person says yes", async () => {
  const { provider, kept, code } = program(async (url) => {
    expect(url.pathname).toBe("/connect");
    const request = Object.fromEntries(url.searchParams) as any;
    expect(await boss.call(contract.agents.look, { query: request })).toEqual({
      name: "Editor",
      returnsTo: "127.0.0.1:7777",
      local: true,
    });
    const { redirect } = await boss.call(contract.agents.approve, { body: { request, days: 1 } });
    const back = new URL(redirect);
    expect(back.searchParams.get("iss")).toBe(server.config.HIRZ_URL);
    return back.searchParams.get("code")!;
  });
  const options = { serverUrl: `${server.config.HIRZ_URL}/mcp`, fetchFn: throughTest };
  expect(await auth(provider, options)).toBe("REDIRECT");
  expect(await auth(provider, { ...options, authorizationCode: code(), iss: server.config.HIRZ_URL })).toBe(
    "AUTHORIZED",
  );
  const it = await agent(kept.tokens.access_token);
  expect((await it.read("projects.list")).items[0].slug).toBe("shop");
  const { items } = await boss.call(contract.agents.list);
  expect(items[0]).toMatchObject({ name: "Editor", values: false, changes: true });
});
test("a code works once, for its own program, with its own proof", async () => {
  const client = server.client();
  const post = (path: string, body: Record<string, string>) =>
    fetch(server.url + path, { method: "POST", body: new URLSearchParams(body) });
  const register = async (redirect_uris: string[]) =>
    (await client.fetch("/oauth/register", { method: "POST", body: { client_name: "X", redirect_uris } })).json();
  const { client_id } = await register(["https://good.example.com/back"]);
  const verifier = "v".repeat(50);
  const code_challenge = new Bun.CryptoHasher("sha256").update(verifier).digest("base64url");
  const request = {
    client_id,
    redirect_uri: "https://good.example.com/back",
    response_type: "code" as const,
    code_challenge,
    code_challenge_method: "S256" as const,
  };
  const newCode = async () => {
    const { redirect } = await boss.call(contract.agents.approve, { body: { request } });
    return new URL(redirect).searchParams.get("code")!;
  };
  const claim = (code: string, more: Record<string, string> = {}) =>
    post("/oauth/token", {
      grant_type: "authorization_code",
      code,
      client_id,
      redirect_uri: request.redirect_uri,
      code_verifier: verifier,
      ...more,
    });
  const code = await newCode();
  const answers = await Promise.all(Array.from({ length: 8 }, () => claim(code)));
  expect(answers.filter((a) => a.ok)).toHaveLength(1);
  // A wrong proof also ends the code.
  const second = await newCode();
  expect((await claim(second, { code_verifier: "w".repeat(50) })).status).toBe(400);
  expect((await claim(second)).status).toBe(400);
  const other = await register(["https://good.example.com/back", "https://other.example.com"]);
  expect((await claim(await newCode(), { client_id: other.client_id })).status).toBe(400);
  // Another address, a changed id, another server, and addresses that lead nowhere good.
  const look = (more: object) => refused(boss.call(contract.agents.look, { query: { ...request, ...more } }));
  expect((await look({ redirect_uri: "https://evil.example.com/back" })).status).toBe(400);
  expect((await look({ client_id: `${client_id}x` })).status).toBe(400);
  expect((await look({ resource: "https://other.example.com/mcp" })).status).toBe(400);
  for (const bad of [
    "javascript:alert(1)//x",
    "http://example.com/back",
    "data:text/html,x",
    "https://a@b.example.com",
  ])
    expect((await register([bad])).error).toBe("invalid_redirect_uri");
});
test("somebody seen through the eyes of an administrator cannot be given an agent", async () => {
  const guest = await join(server, boss, "Watched");
  const { items } = await boss.call(contract.organizations.members);
  const { id } = items.find((m) => m.email === guest.person.email)!;
  await boss.call(contract.organizations.assumeMember, { member: id, body: { reason: "Help" } } as never);
  expect((await refused(boss.call(contract.agents.create, { body: { name: "Trick" } }))).status).toBe(403);
  await boss.call(contract.organizations.stopAssuming);
});
