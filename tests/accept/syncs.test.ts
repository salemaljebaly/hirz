import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract, type SyncFacts, type SyncKind, showsOf, syncKinds } from "@hirz/contracts";
import { standIns } from "../support/services";
import { type SyncBench, syncBench } from "../support/syncs";

/** Every service goes through the same story. Set ONLY=github,gitlab to look at some of them. */
const only = Bun.env.ONLY?.split(",");
let bench: SyncBench;
beforeAll(async () => {
  bench = await syncBench();
}, 30_000);
afterAll(() => bench.server.stop());

const kinds = Object.keys(syncKinds) as SyncKind[];
test("every service has a stand-in or a real server to prove it", () => {
  const elsewhere: SyncKind[] = ["hashicorp-vault"];
  expect(kinds.filter((kind) => !standIns[kind] && !elsewhere.includes(kind))).toEqual([]);
});

const factsOf = (kind: SyncKind): SyncFacts => syncKinds[kind];
// A place with a fixed set of names has a story of its own, below.
const usual = kinds.filter((kind) => standIns[kind] && !factsOf(kind).takes);
for (const kind of usual.filter((kind) => !only || only.includes(kind))) {
  const facts = factsOf(kind);
  test(`${facts.title}: create, change, rename, delete, by hand, and three kinds of trouble`, async () => {
    const stand = await standIns[kind]!();
    const { road, boss, project } = bench;
    const { there } = stand;
    road.use(stand);
    const [first, second, renamed] = stand.names ?? ["API_KEY", "DATABASE_URL", "DATABASE_ADDRESS"];
    const others = there.values;
    const path = await bench.folder({ [first]: "one", [second]: "postgres://a:b@c/d?e=f&g=\"h\" 'i' $j" });
    const { id } = await bench.prepare(kind, stand, path);

    // Nothing is sent before somebody said yes to the plan.
    const plan = await bench.plan(id);
    expect(plan.counts).toMatchObject({ create: 2, update: 0, delete: 0 });
    expect(road.writes).toEqual([]);
    expect((await bench.run(id)).state).toBe("new");

    expect(await bench.start(id)).toMatchObject({ state: "in-step", problem: null, items: 2 });
    expect(there.values).toEqual({ ...others, [first]: "one", [second]: "postgres://a:b@c/d?e=f&g=\"h\" 'i' $j" });
    // A second look finds nothing to do.
    road.writes = [];
    expect((await bench.run(id)).state).toBe("in-step");
    expect(road.writes).toEqual([]);

    await bench.put(path, { [first]: "two" });
    await bench.run(id, false);
    expect(there.values[first]).toBe("two");

    await boss.call(contract.secrets.write, {
      project,
      body: { environment: "dev", path, secrets: [{ name: second, newName: renamed }] },
    });
    await bench.run(id, false);
    expect(Object.keys(there.values).sort()).toEqual([...Object.keys(others), first, renamed].sort());

    if (showsOf(facts, stand.target) !== "names") {
      // Found and reported, and left alone when that was asked for.
      await boss.call(contract.syncs.update, { project, sync: id, body: { repair: false } });
      there.set(first, "by hand");
      const found = await bench.run(id);
      expect(found.state).toBe("changed-there");
      // Some services have one time of change for everything.
      if (facts.coarse) expect(found.keys).toContain(first);
      else expect(found.keys).toEqual([first]);
      expect(there.values[first]).toBe("by hand");
      await boss.call(contract.syncs.update, { project, sync: id, body: { repair: true } });
      expect((await bench.run(id)).state).toBe("in-step");
      expect(there.values[first]).toBe("two");
      const [run] = (await boss.call(contract.syncs.runs, { project, sync: id })).items;
      expect(run).toMatchObject({ repaired: found.keys, updated: found.keys });
    }
    there.delete(first);
    expect((await bench.run(id)).state).toBe("in-step");
    expect(there.values[first]).toBe("two");

    for (const [trouble, state] of [
      ["limited", "limited"],
      ["denied", "refused"],
      ["down", "down"],
    ] as const) {
      road.trouble = trouble;
      const now = await bench.run(id);
      expect([trouble, now.state]).toEqual([trouble, state]);
      expect(now.problem).toBeTruthy();
      expect(now.nextTryAt).toBeTruthy();
    }
    road.trouble = "none";
    expect((await bench.run(id)).state).toBe("in-step");

    // The service does the work and its answer is lost.
    await bench.put(path, { LATE_ONE: "late" });
    road.writes = [];
    road.trouble = "lost";
    const lost = await bench.run(id, false);
    const lateOne = () => Object.keys(there.values).find((key) => /late.one/i.test(key))!;
    const written = road.writes.length;
    // Where a write takes two requests, the second one was never sent.
    if (lateOne()) expect(["in-step", "unknown"]).toContain(lost.state);
    else expect(lost.state).toBe("unknown");
    expect((await bench.run(id)).state).toBe("in-step");
    const late = lateOne();
    expect(there.values[late]).toBe("late");
    if (lost.state === "in-step") expect(road.writes.length).toBe(written);

    await bench.remove(path, [renamed]);
    await bench.run(id, false);
    expect(Object.keys(there.values).sort()).toEqual([...Object.keys(others), first, late].sort());
    // What somebody else put there was never touched.
    expect(there.values).toMatchObject(others);

    await boss.call(contract.syncs.delete, { project, sync: id, query: { remove: "true" } });
    await bench.run(id).catch(() => undefined);
    expect(there.values).toEqual(others);
  }, 30_000);
}

test("Microsoft Entra ID: the token of the SCIM server follows its secret, and stays when the sync goes", async () => {
  const kind = "azure-entra-id-scim";
  const stand = await standIns[kind]!();
  const { road, boss, project } = bench;
  road.use(stand);
  const path = await bench.folder({ SCIM_TOKEN: "one", SCIM_URL: "https://scim.example.com", OTHER: "not sent" });
  const { id } = await bench.prepare(kind, stand, path);
  expect((await bench.plan(id)).changes.map(({ key }) => key)).toEqual(["BaseAddress", "SecretToken"]);
  expect(await bench.start(id)).toMatchObject({ state: "in-step", items: 2, shows: "names" });
  expect(stand.there.values).toEqual({ BaseAddress: "https://scim.example.com", SecretToken: "one" });

  await bench.put(path, { SCIM_TOKEN: "two" });
  await bench.run(id, false);
  expect(stand.there.values.SecretToken).toBe("two");
  road.writes = [];
  expect((await bench.run(id)).state).toBe("in-step");
  expect(road.writes).toEqual([]);

  road.trouble = "denied";
  expect((await bench.run(id)).state).toBe("refused");
  road.trouble = "none";
  await boss.call(contract.syncs.delete, { project, sync: id, query: { remove: "true" } });
  await bench.run(id).catch(() => undefined);
  expect(stand.there.values.SecretToken).toBe("two");
  expect((await boss.call(contract.syncs.list, { project })).items.some((sync) => sync.id === id)).toBe(false);
});
