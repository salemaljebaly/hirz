import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { until } from "../support/cli";
import { driver, gate, languages } from "../support/sdk";
import { join, owner, type TestServer, testServer } from "../support/server";

/** The same behaviour in every language. A language whose tools are missing here fails, it is not left out. */
let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
beforeAll(async () => {
  server = await testServer();
  boss = await owner(server);
}, 60_000);
afterAll(() => server.stop());

const chosen = process.env.HIRZ_SDK ? [process.env.HIRZ_SDK] : Object.keys(languages);
describe.each(chosen)("%s", (language) => {
  let sdk: ReturnType<typeof driver>;
  let way: ReturnType<typeof gate>;
  let project: string;
  let options: Record<string, unknown>;
  const write = (values: Record<string, string>) =>
    boss.call(contract.secrets.write, {
      project,
      body: { environment: "dev", secrets: Object.entries(values).map(([name, value]) => ({ name, value })) },
    });
  const open = (more: object = {}) => sdk.do("open", { ...options, ...more });
  const reads = () => way.seen.filter((r) => r.method === "GET").length;

  beforeAll(async () => {
    await languages[language]!.build?.();
    project = (await boss.call(contract.projects.create, { body: { name: `For ${language}` } })).slug;
    await write({ API_KEY: "first", URL: "https://${API_KEY}/x", ARABIC: 'حِرز 🔑\n"two" \\ lines', EMPTY: "" });
    const { token } = await boss.call(contract.tokens.create, { body: { name: language, days: 1 } });
    way = gate(server.url);
    options = { url: way.url, token, project, environment: "dev", refreshSeconds: 60, staleSeconds: 60 };
    sdk = driver(language);
  }, 300_000);
  afterAll(async () => {
    sdk.stop();
    await way.close();
  });

  test("reads values exactly as they were written, with references filled in", async () => {
    await open();
    const values = { API_KEY: "first", URL: "https://first/x", ARABIC: 'حِرز 🔑\n"two" \\ lines', EMPTY: "" };
    expect((await sdk.do("all")).values).toEqual(values);
    expect((await sdk.do("get", { name: "ARABIC" })).value).toBe(values.ARABIC);
    expect((await sdk.do("get", { name: "EMPTY" })).value).toBe("");
  });
  test("a name that is not there is an error that says where it looked", async () => {
    expect(await sdk.refused("get", { name: "NOTHING" })).toEqual({
      status: 404,
      code: "not_found",
      message: "There is no secret NOTHING in dev /.",
    });
  });
  test("many readers at once cause one request, and a fresh value causes none", async () => {
    await open();
    const before = reads();
    const { values } = await sdk.do("many", { name: "API_KEY", times: 40 });
    expect(values).toEqual(Array(40).fill("first"));
    await sdk.do("get", { name: "URL" });
    expect(reads()).toBe(before + 1);
  });
  test("a changed value arrives after the refresh time, and an unchanged one is not sent again", async () => {
    await open({ refreshSeconds: 0.3 });
    await sdk.do("get", { name: "API_KEY" });
    await Bun.sleep(350);
    await sdk.do("get", { name: "API_KEY" });
    expect(way.seen.at(-1)!.status).toBe(304);
    await write({ API_KEY: "second" });
    await Bun.sleep(350);
    expect((await sdk.do("get", { name: "API_KEY" })).value).toBe("second");
  });
  test("a listener hears the names that changed, and no values", async () => {
    await open({ refreshSeconds: 0.3 });
    await sdk.do("listen");
    await sdk.do("get", { name: "API_KEY" });
    await write({ API_KEY: "third", NEW: "x" });
    const heard = await until(async () => {
      const { changes } = await sdk.do("changes");
      return changes.length ? changes : undefined;
    });
    expect(heard).toEqual([["API_KEY", "NEW", "URL"]]);
    await sdk.do("close");
  });
  test("writes and deletes in one commit each, and reads its own write", async () => {
    await open();
    await sdk.do("get", { name: "API_KEY" });
    await sdk.do("set", { values: { MADE: 'here "quoted" 🔑' }, message: `From ${language}` });
    expect((await sdk.do("get", { name: "MADE" })).value).toBe('here "quoted" 🔑');
    const { items } = await boss.call(contract.secrets.commits, { project, query: { environment: "dev" } });
    expect(items[0]!.message).toBe(`From ${language}`);
    await sdk.do("delete", { names: ["MADE"] });
    expect((await sdk.refused("get", { name: "MADE" })).code).toBe("not_found");
  });
  test("a short failure is tried again, waits as asked, and a write is sent with one key", async () => {
    await open();
    let left = 2;
    way.break(() => (left-- > 0 ? new Response("busy", { status: 429, headers: { "retry-after": "1" } }) : undefined));
    const started = Date.now();
    await sdk.do("set", { values: { RETRIED: "yes" }, message: "Once" });
    expect(Date.now() - started).toBeGreaterThan(1900);
    way.break();
    const keys = way.seen.slice(-3).map((r) => r.key);
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toBeTruthy();
  });
  test("while the server is down the last values are used until they are too old", async () => {
    await open({ refreshSeconds: 0.2, staleSeconds: 2.5 });
    expect((await sdk.do("get", { name: "RETRIED" })).value).toBe("yes");
    await way.close();
    await Bun.sleep(250);
    expect((await sdk.do("get", { name: "RETRIED" })).value).toBe("yes");
    await Bun.sleep(2700);
    expect(await sdk.refused("get", { name: "RETRIED" })).toEqual({
      status: 0,
      code: "unreachable",
      message: "The server cannot be reached.",
    });
    way.open();
    expect((await sdk.do("get", { name: "RETRIED" })).value).toBe("yes");
    way.break(() => new Response("<html>bad gateway</html>", { status: 502 }));
    await Bun.sleep(250);
    expect((await sdk.do("get", { name: "RETRIED" })).value).toBe("yes");
    way.break();
  });
  test("taking access away ends the values at once, also while the server is down later", async () => {
    const guest = await join(server, boss, `Guest ${language}`);
    await boss.call(contract.projects.grant, {
      project,
      body: { principal: { kind: "user", id: guest.person.id }, role: "viewer" },
    });
    const { token } = await guest.call(contract.tokens.create, { body: { name: "Guest", days: 1 } });
    await open({ token, refreshSeconds: 0.2 });
    await sdk.do("all");
    const { items } = await guest.call(contract.tokens.list);
    await guest.call(contract.tokens.revoke, { token: items[0]!.id });
    await Bun.sleep(250);
    expect(await sdk.refused("get", { name: "API_KEY" })).toMatchObject({ status: 401 });
    await way.close();
    expect((await sdk.refused("get", { name: "API_KEY" })).code).toBe("unreachable");
    way.open();
  });
  test("it does not follow a redirect, which could carry the token away", async () => {
    let asked = 0;
    const other = Bun.serve({
      port: 0,
      fetch: () => {
        asked++;
        return Response.json({ items: [], etag: "x" });
      },
    });
    way.break(() => Response.redirect(`http://localhost:${other.port}/`, 302));
    await open();
    await sdk.refused("get", { name: "API_KEY" });
    expect(asked).toBe(0);
    way.break();
    await other.stop(true);
  });
  test("it refuses an address without encryption, and says what is missing", async () => {
    expect((await sdk.refused("open", { ...options, url: "http://secrets.example.com" })).message).toContain(
      "not encrypted",
    );
    expect((await sdk.refused("open", { ...options, token: "" })).message).toContain("HIRZ_TOKEN");
  });
  test("any other route can be called, and printing the client shows no token and no value", async () => {
    await open();
    await sdk.do("get", { name: "RETRIED" });
    const { answer } = await sdk.do("call", { method: "GET", path: "/v1/projects" });
    expect(answer.items.map((p: { slug: string }) => p.slug)).toContain(project);
    const { text } = await sdk.do("show");
    expect(text).toContain(project);
    expect(text).not.toContain(options.token as string);
    expect(text).not.toContain("third");
  });
});
