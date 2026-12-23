import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { contract } from "@hirz/contracts";
import { sql } from "drizzle-orm";
import { work } from "../../apps/api/src/jobs";
import { start } from "../../apps/api/src/services";
import { plant, tracesOf } from "./canaries";
import { until } from "./cli";
import { repository } from "./repository";
import { type Client, owner, refused, testServer } from "./server";
import { type RepositoryHost, repositoryHosts } from "./services/repositories";
import { Road } from "./syncs";

const { connections, events, leaks, notices, projects, repositories } = contract;
const outside = "https://hirz.example.com";
/** Looks like a token of GitHub, and is one of nobody. */
export const newSecret = () => plant(`ghp_${randomBytes(27).toString("hex").slice(0, 36)}`);

/** The same story for every service: what was committed before, what is pushed now, and what goes wrong. */
export function leakStory(kind: keyof typeof repositoryHosts) {
  const road = new Road();
  const host: RepositoryHost = repositoryHosts[kind]();
  const shop = repository();
  const quiet = repository();
  const project = "shop";
  let server: Awaited<ReturnType<typeof testServer>>;
  let boss: Awaited<ReturnType<typeof owner>>;
  let worker: Awaited<ReturnType<typeof start>>;
  let connection: string;
  const values = [newSecret(), newSecret()];
  let second: string;

  beforeAll(async () => {
    road.use({ routes: host.routes });
    server = await testServer({ HIRZ_URL: outside }, { send: road.send });
    boss = await owner(server, "Boss");
    await boss.call(projects.create, { body: { name: "Shop" } });
    worker = await start(server.config, { worker: true, mail: async () => {}, send: road.send });
    await work(worker);
    shop.write("src/app.ts", `const token = "${values[0]}";\n`);
    shop.commit("first");
    shop.write("src/app.ts", "const token = process.env.TOKEN;\n");
    shop.write("deploy/prod env/.env", `# database\nAPI_TOKEN=${values[1]}\n`);
    second = shop.commit("clean up", "Ada Example");
    quiet.write("README.md", "nothing here\n");
    quiet.commit("first");
    host.add("42", "acme/shop", shop);
    host.add("43", "acme/quiet", quiet);
    const [name, settings] = host.connection;
    ({ id: connection } = await boss.call(connections.create, { body: { kind: name, name: "Code", settings } }));
  }, 60_000);
  afterAll(async () => {
    await worker?.stop();
    await server?.stop();
    shop.remove();
    quiet.remove();
  }, 60_000);

  const listed = async (who: Client = boss, query: object = {}) =>
    who.call(leaks.list, { project, query: { state: "all", ...query } });
  const watched = async (name: string) =>
    (await boss.call(repositories.list, { project })).items.find((one) => one.name === name)!;
  /** What the service does after a push. */
  const call = (hash: string) =>
    Promise.all(
      host.hooks.map(({ url }) =>
        fetch(url.replace(outside, server.url), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(host.payload(hash)),
        }),
      ),
    );
  const found = (path: string, seconds = 60) =>
    until(async () => (await listed()).items.find((one) => one.path === path), seconds);

  test("reads everything that was ever committed, and shows where each secret came in", async () => {
    const { items } = await boss.call(repositories.choices, { project, query: { connection } });
    expect(items.map(({ name, watched }) => [name, watched])).toEqual([
      ["acme/shop", false],
      ["acme/quiet", false],
    ]);
    expect(
      (await refused(boss.call(repositories.add, { project, body: { connection, repositories: ["acme/no"] } }))).code,
    ).toBe("provider_failed");
    await boss.call(repositories.add, { project, body: { connection, repositories: ["acme/shop"] } });
    const again = refused(boss.call(repositories.add, { project, body: { connection, repositories: ["acme/shop"] } }));
    expect((await again).code).toBe("already_exists");

    const env = await found("deploy/prod env/.env");
    expect(env).toMatchObject({
      ...{ name: "API_TOKEN", line: 2, commit: second, author: "Ada Example", state: "open", secret: null },
      shown: `ghp_…${values[1]!.slice(-4)}`,
    });
    // It is gone from the file, and still in the history.
    expect(await found("src/app.ts")).toMatchObject({ line: 1, author: "Someone" });
    const line = {
      github: `/blob/${second}/deploy/prod%20env/.env#L2`,
      gitlab: `/-/blob/${second}/deploy/prod%20env/.env#L2`,
      bitbucket: `/src/${second}/deploy/prod%20env/.env#lines-2`,
    };
    expect(env.link).toBe(`${host.url}/acme/shop${line[kind]}`);
    expect(await watched("acme/shop")).toMatchObject({ state: "watched", commits: 2, open: 2, problem: null });
    const { items: told } = await boss.call(notices.list);
    expect(told).toMatchObject([
      { kind: "leaks-found", data: { name: "acme/shop", count: "2" }, page: "/projects/shop/leaks" },
    ]);
  }, 60_000);

  test("finds what is pushed as soon as the service says so", async () => {
    await until(() => host.hooks.length);
    expect(host.hooks[0]!.url).toStartWith(`${outside}/v1/pushed/`);
    shop.write("pushed.env", `KEY=${newSecret()}\n`);
    const before = performance.now();
    const [answer] = await call(shop.commit("oops"));
    expect(answer!.status).toBe(202);
    await found("pushed.env");
    expect(performance.now() - before).toBeLessThan(20_000);
    expect((await watched("acme/shop")).told).toBe(true);
    expect((await fetch(`${server.url}/v1/pushed/somethingelse`, { method: "POST" })).status).toBe(404);
  }, 60_000);

  test("finds what was pushed and taken back a moment later", async () => {
    shop.write("taken-back.env", `KEY=${newSecret()}\n`);
    const lost = shop.commit("oops again");
    shop.git("reset", "-q", "--hard", "HEAD~1");
    await call(lost);
    expect(await found("taken-back.env")).toMatchObject({ commit: lost });
  }, 60_000);

  test("finds what is pushed within a minute when the service never calls", async () => {
    host.mayTell = false;
    await boss.call(repositories.add, { project, body: { connection, repositories: ["acme/quiet"] } });
    await until(async () => (await watched("acme/quiet")).state === "watched", 30);
    expect((await watched("acme/quiet")).told).toBe(false);
    quiet.write("quiet.env", `KEY=${newSecret()}\n`);
    quiet.commit("oops");
    const before = performance.now();
    await found("quiet.env", 60);
    expect(performance.now() - before).toBeLessThan(60_000);
  }, 120_000);

  test("goes on when a repository gets another name", async () => {
    host.rename("42", "acme/store");
    shop.write("renamed.env", `KEY=${newSecret()}\n`);
    await call(shop.commit("after the move"));
    expect(await found("renamed.env")).toMatchObject({ repository: { name: "acme/store" } });
  }, 60_000);

  test("lets stay what the repository itself allows, and nothing else", async () => {
    const [one] = (await server.database.system.execute(sql`select fingerprint from leaks where path = 'pushed.env'`))
      .rows;
    shop.write(".hirz-allow", `${one!.fingerprint} # an example\n`);
    await call(shop.commit("allow it"));
    await until(async () => (await listed(boss, { state: "fine" })).items.length);
    const { items, counts } = await listed(boss, { state: "fine" });
    expect(items).toMatchObject([{ path: "pushed.env", closed: { by: ".hirz-allow" } }]);
    expect(counts).toEqual({ open: 5, changed: 0, fine: 1 });
  }, 60_000);

  test("says so when it cannot read any more, and when it can again", async () => {
    road.trouble = "denied";
    await boss.call(repositories.look, { project, repository: "acme/store" });
    const bad = await until(async () => {
      const now = await watched("acme/store");
      return now.state === "failing" ? now : undefined;
    });
    expect(bad.problem).toContain("does not accept the credential");
    const { items } = await boss.call(notices.list);
    expect(items[0]).toMatchObject({ kind: expect.stringMatching(/repository-failed|connection-failing/) });
    road.trouble = "none";
    await boss.call(repositories.look, { project, repository: "acme/store" });
    await until(async () => (await watched("acme/store")).state === "watched");
    const { items: happened } = await boss.call(events.list, { project, query: { last: "true" } });
    const kinds = happened.map(({ kind }) => kind);
    expect(kinds).toContain("repository.failed");
    expect(kinds).toContain("repository.recovered");
  }, 60_000);

  test("keeps the value of no secret that it found", async () => {
    const { rows } = await server.database.system.execute<{ name: string }>(
      sql`select format('%I.%I', schemaname, tablename) as name from pg_tables where schemaname in ('public', 'jobs')`,
    );
    const all: string[] = [];
    for (const { name } of rows)
      for (const { row } of (await server.database.system.execute(sql`select t::text as row from ${sql.raw(name)} t`))
        .rows)
        all.push(String(row));
    const text = [...all, ...server.logs].join("\n");
    expect(text).toContain("deploy/prod env/.env");
    for (const value of values) for (const trace of tracesOf(value)) expect(text.includes(trace)).toBe(false);
  }, 60_000);

  test("takes its webhook along when it stops, and forgets what it found", async () => {
    expect((await refused(boss.call(connections.delete, { connection }))).code).toBe("in_use");
    await boss.call(repositories.remove, { project, repository: "acme/store" });
    await until(() => host.hooks.length === 0);
    expect((await listed()).items.map(({ path }) => path)).toEqual(["quiet.env"]);
    await boss.call(repositories.remove, { project, repository: "acme/quiet" });
    await boss.call(connections.delete, { connection });
  }, 60_000);
}
