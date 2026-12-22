import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract, type SyncFacts, type SyncKind, syncKinds } from "@hirz/contracts";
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

for (const kind of kinds.filter((kind) => standIns[kind] && (!only || only.includes(kind)))) {
  const facts: SyncFacts = syncKinds[kind];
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

    if (facts.shows !== "names") {
      // Found and reported, and left alone when that was asked for.
      await boss.call(contract.syncs.update, { project, sync: id, body: { repair: false } });
      there.set(first, "by hand");
      expect(await bench.run(id)).toMatchObject({ state: "changed-there", keys: [first] });
      expect(there.values[first]).toBe("by hand");
      await boss.call(contract.syncs.update, { project, sync: id, body: { repair: true } });
      expect((await bench.run(id)).state).toBe("in-step");
      expect(there.values[first]).toBe("two");
      const [run] = (await boss.call(contract.syncs.runs, { project, sync: id })).items;
      expect(run).toMatchObject({ repaired: [first], updated: [first] });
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
    const late = Object.keys(there.values).find((key) => /late.one/i.test(key))!;
    expect(there.values[late]).toBe("late");
    const written = road.writes.length;
    expect(["in-step", "unknown"]).toContain(lost.state);
    expect((await bench.run(id)).state).toBe("in-step");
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
