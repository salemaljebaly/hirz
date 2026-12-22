import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { kindsOf, readAll, rowCounts } from "../support/moves";
import { owner } from "../support/server";
import { type SyncBench, syncBench } from "../support/syncs";

let bench: SyncBench;
beforeAll(async () => {
  bench = await syncBench();
}, 30_000);
afterAll(() => bench.server.stop());

const { compare, write } = contract.migrations;
const from = (all: Record<string, string>, more: object = {}) => ({
  kind: "files" as const,
  source: { files: Object.entries(all).map(([path, content]) => ({ path, content })) },
  ...more,
});
const shop = async (name: string) => (await bench.boss.call(contract.projects.create, { body: { name } })).slug;

test("a dry run writes nothing and lists everything that has no equal", async () => {
  const files = { ".env": "A=1\nB=${NOWHERE}\n", ".env.example": "A=\n", "x/.env": "no\n", "my dir/.env.prod": "C=3" };
  const before = await rowCounts(bench);
  const report = await bench.boss.call(compare, { body: from(files, { to: { name: "Looked at" } }) });
  expect(await rowCounts(bench)).toEqual(before);
  expect(report).toMatchObject({ written: false, project: { slug: "looked-at", isNew: true }, folders: 1 });
  expect(kindsOf(report)).toEqual(["reference dev:/B", "skipped-file .env.example", "unreadable-file x/.env 1"]);
  expect(report.renamed).toEqual([{ kind: "folder", from: "/my dir", to: "/my_dir", where: "" }]);
  expect(report.changes.map(({ environment, path, name, kind }) => [environment, path, name, kind])).toEqual([
    ["dev", "/", "A", "create"],
    ["dev", "/", "B", "create"],
    ["prod", "/my_dir", "C", "create"],
  ]);
  const { items } = await bench.boss.call(contract.projects.list);
  expect(items.map(({ name }) => name)).not.toContain("Looked at");
});

test("what somebody saw is what they get, whatever the new project is called", async () => {
  await shop("Twice");
  for (const name of ["المتجر", "商店", "twice"]) {
    const body = from({ ".env": "A=1\n" }, { to: { name } });
    const { id, project } = await bench.boss.call(compare, { body });
    expect(await bench.boss.call(write, { body: { ...body, id } })).toMatchObject({ written: true, project });
  }
});

test("what is here stays unless somebody says so, and nothing is ever deleted", async () => {
  const project = await shop("Kept");
  const at = { environment: "dev", path: "/" };
  const secrets = [
    { name: "A", value: "mine", comment: "Do not lose this" },
    { name: "ONLY_HERE", value: "1" },
  ];
  await bench.boss.call(contract.secrets.write, { project, body: { ...at, secrets } });
  const body = from({ ".env": "A=theirs\nNEW=2\n" }, { to: { project } });
  const kept = await bench.boss.call(write, { body });
  expect(kept.environments).toMatchObject([{ slug: "dev", create: 1, update: 0, keep: 1, check: { matches: true } }]);
  expect(await readAll(bench, project)).toEqual({ "dev:/A": "mine", "dev:/NEW": "2", "dev:/ONLY_HERE": "1" });

  const replaced = await bench.boss.call(write, { body: { ...body, replace: true } });
  expect(replaced.environments).toMatchObject([{ create: 0, update: 1, keep: 0, same: 1 }]);
  expect(await readAll(bench, project)).toEqual({ "dev:/A": "theirs", "dev:/NEW": "2", "dev:/ONLY_HERE": "1" });
  const { comment } = await bench.boss.call(contract.secrets.get, { project, name: "A", query: at });
  expect(comment).toBe("Do not lose this");
});

test("only what was looked at is written", async () => {
  const project = await shop("Seen");
  const body = from({ ".env": "A=1\n" }, { to: { project } });
  const { id } = await bench.boss.call(compare, { body });
  const secrets = [{ name: "A", value: "faster" }];
  await bench.boss.call(contract.secrets.write, { project, body: { environment: "dev", secrets } });
  await expect(bench.boss.call(write, { body: { ...body, id } })).rejects.toMatchObject({ code: "conflict" });
  expect(await readAll(bench, project)).toEqual({ "dev:/A": "faster" });
});

test("a broken rule stops all of it", async () => {
  const project = await shop("Strict");
  await bench.boss.call(contract.rules.create, {
    project,
    body: { name: "Capitals", rule: { namePattern: "^[A-Z_]+$" } },
  });
  const before = await rowCounts(bench);
  const body = from({ ".env": "GOOD=1\n", ".env.prod": "bad=1\n", ".env.test": "GOOD=1\n" }, { to: { project } });
  await expect(bench.boss.call(write, { body })).rejects.toMatchObject({ code: "rule_broken" });
  expect(await rowCounts(bench)).toEqual(before);
});

test("a protected environment gets a request, and it is written once that is approved", async () => {
  const project = await shop("Guarded");
  const approvers = [{ kind: "user" as const, id: bench.boss.person.id }];
  await bench.boss.call(contract.policies.create, {
    project,
    body: { kind: "change", name: "Production", environments: ["prod"], steps: [{ approvers, needed: 1 }] },
  });
  const body = from({ ".env": "A=1\n", ".env.prod": "A=2\n" }, { to: { project } });
  const look = await bench.boss.call(compare, { body });
  expect(look.environments.map(({ slug, needsApproval }) => [slug, needsApproval])).toEqual([
    ["dev", false],
    ["prod", true],
  ]);
  const done = await bench.boss.call(write, { body });
  expect(done.requests).toHaveLength(1);
  expect(done.environments.map(({ check }) => check?.matches)).toEqual([true, undefined]);
  expect(await readAll(bench, project)).toEqual({ "dev:/A": "1" });
});

test("nobody moves more than they may read and write", async () => {
  const project = await shop("Closed");
  const { server, boss } = bench;
  const stranger = await owner(server, "Stranger");
  const body = from({ ".env": "A=1\n" }, { to: { project } });
  await expect(stranger.call(compare, { body })).rejects.toMatchObject({ code: "not_found" });

  const { token } = await boss.call(contract.tokens.create, {
    body: { name: "Only looks", limits: [{ effect: "allow", actions: ["project.read", "secrets.list"] }] },
  });
  const narrow = server.client();
  narrow.token = token;
  for (const to of [{ project }, {}])
    await expect(narrow.call(compare, { body: { ...body, to } })).rejects.toMatchObject({ code: "not_allowed" });
});

test("ten thousand secrets in one go", async () => {
  const project = await shop("Large");
  const files = Object.fromEntries(
    Array.from({ length: 10 }, (_, i) => [
      `service-${i}/.env`,
      Array.from({ length: 1000 }, (_, n) => `NAME_${n}=value ${n}`).join("\n"),
    ]),
  );
  const start = performance.now();
  const report = await bench.boss.call(write, { body: from(files, { to: { project } }) });
  expect(report.environments).toMatchObject([{ slug: "dev", create: 10_000, check: { matches: true } }]);
  expect(performance.now() - start).toBeLessThan(20_000);
}, 40_000);
