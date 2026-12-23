import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { decoys as decoyRows, notices } from "@hirz/db";
import { eq } from "drizzle-orm";
import { checkDecoys } from "../../apps/api/src/modules/decoys/engine";
import { join, refused } from "../support/server";
import { awsWithLog, openaiProjects } from "../support/services/decoys";
import { type SyncBench, syncBench } from "../support/syncs";

const { decoys, secrets, connections } = contract;
let bench: SyncBench;
const aws = awsWithLog();
const openai = openaiProjects();
const ids = { aws: "", openai: "" };
beforeAll(async () => {
  bench = await syncBench();
  for (const [name, stand] of Object.entries({ aws, openai })) {
    bench.road.use(stand);
    ids[name as keyof typeof ids] = (await bench.connect(stand)).id;
  }
}, 60_000);
afterAll(() => bench?.server.stop());

let count = 0;
async function plant(kind: "aws-iam" | "openai", settings: Record<string, unknown> = {}) {
  const { boss, project } = bench;
  const path = `/old-${++count}`;
  await boss.call(contract.folders.create, { project, body: { environment: "dev", path } });
  const made = await boss.call(decoys.create, {
    project,
    body: {
      ...{ name: `Bait ${count}`, kind, environment: "dev", path, settings },
      connection: kind === "openai" ? ids.openai : ids.aws,
    },
  });
  const { items } = await boss.call(secrets.list, { project, query: { environment: "dev", path, reveal: "true" } });
  return { ...made, path, values: Object.fromEntries(items.map(({ name, value }) => [name, value ?? ""])) };
}
const alerts = async (name: string) =>
  (await bench.server.services.system.select().from(notices).where(eq(notices.kind, "decoy-used")))
    .filter(({ data }) => data.name === name)
    .map(({ data }) => data.reason);
const look = (id: string) => checkDecoys(bench.server.services, { id });
const usesOf = async (id: string) => (await bench.boss.call(decoys.uses, { project: bench.project, decoy: id })).items;

test("a decoy at AWS opens nothing, and using it raises one alert with the time and the address", async () => {
  const bait = await plant("aws-iam", { user: "nightly-backup" });
  expect(Object.keys(bait.values).sort()).toEqual(["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"]);
  const [[user, own]] = [...aws.users] as [[string, { policies: string[]; keys: Map<string, string> }]];
  expect(user).toMatch(/^nightly-backup-\w{6}$/);
  expect(own.keys.get(bait.values.AWS_ACCESS_KEY_ID!)).toBe(bait.values.AWS_SECRET_ACCESS_KEY);
  expect(own.policies.map((text) => JSON.parse(text).Statement)).toEqual([
    [{ Effect: "Deny", Action: "*", Resource: "*" }],
  ]);
  await look(bait.id);
  expect(await alerts(bait.name)).toEqual([]);

  // In a region that we have never heard of, and the log comes later than the first news.
  const at = Math.floor(Date.now() / 1000) * 1000;
  const arrives = aws.use(bait.values.AWS_ACCESS_KEY_ID!, "ap-south-1", "203.0.113.7", at + 1000);
  await look(bait.id);
  expect(await alerts(bait.name)).toEqual([]);
  arrives();
  await Promise.all([look(bait.id), look(bait.id)]);
  await look(bait.id);
  const said = `${new Date(at + 1000).toISOString().slice(0, 19).replace("T", " ")} UTC · 203.0.113.7 · s3: ListBuckets`;
  expect(await alerts(bait.name)).toEqual([said]);
  expect(await usesOf(bait.id)).toMatchObject([
    { at: new Date(at + 1000).toISOString(), address: "203.0.113.7", client: "aws-cli/2.31", what: "s3: ListBuckets" },
  ]);
  const { items } = await bench.boss.call(contract.events.list, {
    project: bench.project,
    query: { kinds: "decoy.used" },
  });
  expect(items).toHaveLength(1);

  // The same one goes on for a while, and then somebody else begins.
  for (let i = 0; i < 120; i++) aws.use(bait.values.AWS_ACCESS_KEY_ID!, "eu-west-1", "203.0.113.7", at + 2000 + i)();
  await look(bait.id);
  expect(await alerts(bait.name)).toHaveLength(1);
  aws.use(bait.values.AWS_ACCESS_KEY_ID!, "us-east-1", "198.51.100.9", at + 5000)();
  await look(bait.id);
  expect(await alerts(bait.name)).toHaveLength(2);
  const [shown] = (await bench.boss.call(decoys.list, { project: bench.project })).items;
  expect(shown).toMatchObject({ uses: 122, problem: null, lastUse: new Date(at + 5000).toISOString() });
}, 20_000);

test("without the right to read the log it still tells that somebody was there", async () => {
  const bait = await plant("aws-iam");
  aws.state.mayReadLog = false;
  aws.use(bait.values.AWS_ACCESS_KEY_ID!, "eu-west-1", "203.0.113.7", Date.now() + 1000);
  await look(bait.id);
  expect((await alerts(bait.name))[0]).toMatch(/^[\d: -]+ UTC · s3$/);
  const { items } = await bench.boss.call(decoys.list, { project: bench.project });
  expect(items.find(({ id }) => id === bait.id)!.problem).toContain("cloudtrail:LookupEvents");
  aws.state.mayReadLog = true;
});

test("a decoy at OpenAI has no model, and the address beside it tells at once who came", async () => {
  const bait = await plant("openai");
  expect(Object.keys(bait.values).sort()).toEqual(["OPENAI_API_KEY", "OPENAI_BASE_URL"]);
  const project = openai.live().find(({ name }) => /^Internal tools-\w{6}$/.test(name))!;
  expect(project.models).toEqual({ mode: "allow_list", model_ids: [] });

  // The way the programs of OpenAI use it, all at once.
  const { server } = bench;
  const url = bait.values.OPENAI_BASE_URL!.replace(server.config.HIRZ_URL, server.url);
  const come = (address: string) =>
    fetch(`${url}/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${bait.values.OPENAI_API_KEY}`,
        "user-agent": "OpenAI/Python 2.9.0",
        "x-forwarded-for": address,
      },
      body: "{}",
    });
  const answers = await Promise.all(Array.from({ length: 5 }, () => come("203.0.113.20")));
  expect(answers.map(({ status }) => status)).toEqual([401, 401, 401, 401, 401]);
  expect((await answers[0]!.json()).error.code).toBe("invalid_api_key");
  const [said, ...more] = await alerts(bait.name);
  expect(more).toEqual([]);
  expect(said).toMatch(/^[\d: -]+ UTC · 203\.0\.113\.20 · POST \/v1\/chat\/completions$/);
  expect(await usesOf(bait.id)).toHaveLength(5);
  // Who comes a thousand times does not fill the disk.
  for (let i = 0; i < 11; i++) await Promise.all(Array.from({ length: 10 }, () => come("203.0.113.20")));
  const { items } = await bench.boss.call(decoys.list, { project: bench.project });
  expect(items.find(({ id }) => id === bait.id)!.uses).toBe(100);
  expect((await fetch(url.replace(/trap\/[^/]+/, "trap/wrong"))).status).toBe(404);

  // Straight to OpenAI, which only says when.
  openai.use(bait.values.OPENAI_API_KEY!, Date.now() + 60_000);
  await look(bait.id);
  await look(bait.id);
  expect(await alerts(bait.name)).toHaveLength(2);
}, 20_000);

test("nobody learns that it is a decoy, except those who plant them", async () => {
  const { boss, project, server } = bench;
  const bait = await plant("aws-iam", { trap: true });
  expect(bait.values.AWS_ENDPOINT_URL).toContain("/v1/trap/");
  const lina = await join(server, boss, "Lina");
  await boss.call(contract.projects.grant, {
    project,
    body: { principal: { kind: "user", id: lina.person.id }, role: "developer" },
  });
  const where = { environment: "dev", path: bait.path };
  const seen = await lina.call(secrets.list, { project, query: { ...where, reveal: "true" } });
  expect(seen.items.map(({ managedBy }) => managedBy)).toEqual([null, null, null]);
  expect(JSON.stringify(seen)).not.toMatch(/decoy/i);
  const change = lina.call(secrets.write, {
    project,
    body: { ...where, secrets: [{ name: "AWS_ACCESS_KEY_ID", value: "mine" }] },
  });
  const no = await refused(change);
  expect(JSON.stringify([no.message, no.details])).not.toMatch(/decoy/i);
  expect((await refused(lina.call(decoys.list, { project }))).code).toBe("not_allowed");
  const mine = await boss.call(secrets.list, { project, query: where });
  expect(mine.items[0]!.managedBy).toBe(`decoy:${bait.id}`);
});

test("it never takes the place of a real one, and leaves nothing behind", async () => {
  const { boss, project } = bench;
  const path = await bench.folder({ AWS_ACCESS_KEY_ID: "real" });
  const body = { name: "Bad", kind: "aws-iam" as const, connection: ids.aws, environment: "dev", path };
  const before = aws.users.size;
  expect((await refused(boss.call(decoys.create, { project, body }))).code).toBe("already_exists");
  expect(aws.users.size).toBe(before);

  const empty = await bench.folder({ OTHER: "x" });
  aws.state.failAt = "CreateAccessKey";
  const failed = await refused(boss.call(decoys.create, { project, body: { ...body, path: empty } }));
  expect(failed.code).toBe("provider_failed");
  expect(aws.users.size).toBe(before);
  aws.state.failAt = "";
  openai.state.refuseModels = true;
  const projects = openai.live().length;
  const other = { ...body, path: empty, kind: "openai" as const, connection: ids.openai };
  expect((await refused(boss.call(decoys.create, { project, body: other }))).code).toBe("provider_failed");
  expect(openai.live()).toHaveLength(projects);
  openai.state.refuseModels = false;
  expect((await boss.call(secrets.list, { project, query: { environment: "dev", path: empty } })).items).toHaveLength(
    1,
  );

  expect((await refused(boss.call(connections.delete, { connection: ids.aws }))).code).toBe("in_use");
  for (const { id, path } of (await boss.call(decoys.list, { project })).items) {
    await boss.call(decoys.delete, { project, decoy: id });
    expect((await boss.call(secrets.list, { project, query: { environment: "dev", path } })).items).toEqual([]);
  }
  expect(aws.users.size).toBe(0);
  // The project of the same name that was there before is not ours.
  expect(openai.live().map(({ id }) => id)).toEqual(["proj_real"]);
  expect(await bench.server.services.system.$count(decoyRows)).toBe(0);
});

test("it is not planted in a protected folder without the people who protect it", async () => {
  const { boss, project } = bench;
  await boss.call(contract.folders.create, { project, body: { environment: "dev", path: "/guarded" } });
  await boss.call(contract.policies.create, {
    project,
    body: {
      kind: "change",
      name: "Guard",
      environments: ["dev"],
      path: "/guarded",
      steps: [{ approvers: [{ kind: "user", id: boss.person.id }], needed: 1 }],
    },
  });
  const before = aws.users.size;
  const body = { name: "Bait", kind: "aws-iam", environment: "dev", path: "/guarded", connection: ids.aws } as const;
  expect((await refused(boss.call(decoys.create, { project, body: { ...body, settings: {} } }))).code).toBe(
    "approval_needed",
  );
  expect(aws.users.size).toBe(before);
});
