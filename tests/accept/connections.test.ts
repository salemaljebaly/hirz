import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { ProviderError } from "@hirz/providers";
import { sql } from "drizzle-orm";
import { outside } from "../../apps/api/src/core/outside";
import { join, owner, refused } from "../support/server";
import { standIns } from "../support/services";
import { type SyncBench, syncBench } from "../support/syncs";

const { connections } = contract;
let bench: SyncBench;
beforeAll(async () => {
  bench = await syncBench();
}, 30_000);
afterAll(() => bench.server.stop());

test("a credential is tried before it is stored, and no route ever gives it back", async () => {
  const { boss, road, project } = bench;
  const github = await standIns.github!();
  road.use(github);
  const wrong = boss.call(connections.create, {
    body: { kind: "github", name: "Wrong", settings: { token: "stolen-or-wrong" } },
  });
  expect(await refused(wrong)).toMatchObject({ code: "provider_failed", details: { status: 401 } });
  expect((await boss.call(connections.list)).items).toEqual([]);

  const made = await boss.call(connections.create, {
    body: { kind: "github", name: "GitHub", settings: { token: "github-token" } },
  });
  expect(made).toMatchObject({ account: "octocat", hasSecret: true, uses: 0, failingSince: null });
  const answers = [
    made,
    await boss.call(connections.list),
    await boss.call(connections.usable, { project }),
    await boss.call(connections.check, { connection: made.id }),
    await boss.call(connections.update, { connection: made.id, body: { name: "Code" } }),
    await boss.call(contract.audit.list, {}),
  ];
  expect(JSON.stringify(answers)).not.toContain("github-token");
  const { rows } = await bench.execute(sql`select * from connections`);
  expect(JSON.stringify(rows)).not.toContain("github-token");
  expect(Buffer.from(rows[0]!.sealed as Buffer).toString("latin1")).not.toContain("github-token");

  // A new address asks for the token again, so nobody can have it sent to themselves.
  const moved = boss.call(connections.update, {
    connection: made.id,
    body: { settings: { url: "https://evil.example" } },
  });
  expect(await refused(moved)).toMatchObject({ code: "invalid_request", details: { fields: ["token"] } });

  road.trouble = "denied";
  expect(await boss.call(connections.check, { connection: made.id })).toMatchObject({
    lastError: "GitHub refused: it does not accept the credential (401).",
  });
  road.trouble = "none";
  expect((await boss.call(connections.check, { connection: made.id })).failingSince).toBeNull();
});

test("only the projects that were chosen see it, and only who may manage connections changes it", async () => {
  const { boss, server, road, project } = bench;
  road.use(await standIns.github!());
  const other = await boss.call(contract.projects.create, { body: { name: "Other" } });
  const made = await boss.call(connections.create, {
    body: { kind: "github", name: "For one", settings: { token: "github-token" }, projects: [other.id] },
  });
  const seen = async (project: string) => (await boss.call(connections.usable, { project })).items.map((c) => c.id);
  expect(await seen(project)).not.toContain(made.id);
  expect(await seen(other.slug)).toContain(made.id);
  const body = {
    name: "x",
    kind: "github",
    connection: made.id,
    environment: "dev",
    target: { owner: "acme" },
  } as const;
  expect((await refused(boss.call(contract.syncs.create, { project, body }))).code).toBe("not_found");
  await boss.call(contract.syncs.create, { project: other.slug, body });
  expect((await refused(boss.call(connections.delete, { connection: made.id }))).code).toBe("in_use");
  const mine = await boss.call(contract.projects.get, { project });
  const taken = boss.call(connections.update, { connection: made.id, body: { projects: [mine.id] } });
  expect((await refused(taken)).code).toBe("in_use");

  const kim = await join(server, boss, "Kim");
  expect(
    (await refused(kim.call(connections.create, { body: { kind: "github", name: "K", settings: {} } }))).code,
  ).toBe("not_allowed");
  const stranger = await owner(server, "Stranger");
  expect((await refused(stranger.call(connections.check, { connection: made.id }))).code).toBe("not_found");
  expect((await stranger.call(connections.list)).items).toEqual([]);
});

test("addresses inside the network are refused, by name, by redirect and when the name changes its mind", async () => {
  const settings = { HIRZ_ALLOW_PRIVATE_TARGETS: false } as never;
  const at = (...addresses: string[]) => {
    let turn = 0;
    return async () => [addresses[Math.min(turn++, addresses.length - 1)]!];
  };
  for (const url of [
    "https://127.0.0.1/",
    "https://[::1]/",
    "https://[::ffff:10.0.0.1]/",
    "https://169.254.169.254/latest/meta-data",
    "https://2130706433/",
    "https://0x7f.1/",
  ])
    await expect(outside(settings)(url)).rejects.toThrow("inside a private network");
  await expect(outside(settings, at("10.1.2.3"))("https://intern.example/")).rejects.toThrow("private network");
  await expect(outside(settings, at("93.184.216.34"))("http://plain.example/")).rejects.toThrow("https://");
  // The name is asked once, and the connection goes to the address that was checked.
  const once = at("192.0.0.1", "93.184.216.34");
  await expect(outside(settings, once)("https://rebind.example/")).rejects.toThrow("private network");

  // The reason reaches the person who typed the address.
  const { boss, road } = bench;
  road.routes["moved.example"] = () => new Response(null, { status: 302, headers: { location: "http://10.0.0.1/" } });
  const redirected = boss.call(connections.create, {
    body: { kind: "hashicorp-vault", name: "Moved", settings: { url: "https://moved.example", token: "vault-token" } },
  });
  expect(await refused(redirected)).toMatchObject({ code: "provider_failed", details: { status: 302 } });
});

test("a link to the next page cannot lead a credential to another host", async () => {
  const { rest } = await import("@hirz/providers");
  const seen: string[] = [];
  const api = rest("Test", "https://api.example", { authorization: "Bearer x" }, async (url) => {
    seen.push(String(url));
    return Response.json({});
  });
  await expect(api("GET", "https://evil.example/next")).rejects.toBeInstanceOf(ProviderError);
  await api("GET", "https://api.example/next");
  expect(seen).toEqual(["https://api.example/next"]);
});
