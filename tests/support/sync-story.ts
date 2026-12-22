import { expect } from "bun:test";
import { contract, type SyncFacts, type SyncKind, showsOf, syncKinds } from "@hirz/contracts";
import type { StandIn } from "./services/stand-in";
import type { SyncBench } from "./syncs";

/** What is on the other side: a shelf of a stand-in, or a real server that is asked over its own API. */
export type There = {
  values: Record<string, string> | Promise<Record<string, string>>;
  set(key: string, value: string): unknown;
  delete(key: string): unknown;
};
export type Stage = Omit<StandIn, "there"> & {
  there: There;
  /** Nobody can read the values there, not even we. Then only names are compared. */
  blind?: boolean;
};
const url = "postgres://a:b@c/d?e=f&g=\"h\" 'i' $j";

/** Create, change, rename, delete, by hand, and three kinds of trouble. Every service goes through all of it. */
export async function syncStory(bench: SyncBench, kind: SyncKind, stage: Stage) {
  const { road, boss, project } = bench;
  const { there, blind } = stage;
  const facts: SyncFacts = syncKinds[kind];
  road.use(stage);
  const [first, second, renamed] = stage.names ?? ["API_KEY", "DATABASE_URL", "DATABASE_ADDRESS"];
  const values = async () => ({ ...(await there.values) });
  const names = async () => Object.keys(await values()).sort();
  const holds = async (key: string, value: string) => {
    const now = await values();
    if (blind) expect(Object.keys(now)).toContain(key);
    else expect(now[key]).toBe(value);
  };
  const others = await values();
  const path = await bench.folder({ [first]: "one", [second]: url });
  const { id } = await bench.prepare(kind, stage, path);

  // Nothing is sent before somebody said yes to the plan.
  const plan = await bench.plan(id);
  expect(plan.counts).toMatchObject({ create: 2, update: 0, delete: 0 });
  expect(road.writes).toEqual([]);
  expect((await bench.run(id)).state).toBe("new");

  expect(await bench.start(id)).toMatchObject({ state: "in-step", problem: null, items: 2 });
  await holds(first, "one");
  await holds(second, url);
  expect(await names()).toEqual([...Object.keys(others), first, second].sort());
  // A second look finds nothing to do.
  road.writes = [];
  expect((await bench.run(id)).state).toBe("in-step");
  expect(road.writes).toEqual([]);

  await bench.put(path, { [first]: "two" });
  await bench.run(id, false);
  await holds(first, "two");

  await boss.call(contract.secrets.write, {
    project,
    body: { environment: "dev", path, secrets: [{ name: second, newName: renamed }] },
  });
  await bench.run(id, false);
  expect(await names()).toEqual([...Object.keys(others), first, renamed].sort());

  if (showsOf(facts, stage.target) !== "names") {
    // Found and reported, and left alone when that was asked for.
    await boss.call(contract.syncs.update, { project, sync: id, body: { repair: false } });
    await there.set(first, "by hand");
    const found = await bench.run(id);
    expect(found.state).toBe("changed-there");
    // Some services have one time of change for everything.
    if (facts.coarse) expect(found.keys).toContain(first);
    else expect(found.keys).toEqual([first]);
    await holds(first, "by hand");
    await boss.call(contract.syncs.update, { project, sync: id, body: { repair: true } });
    expect((await bench.run(id)).state).toBe("in-step");
    await holds(first, "two");
    const [run] = (await boss.call(contract.syncs.runs, { project, sync: id })).items;
    expect(run).toMatchObject({ repaired: found.keys, updated: found.keys });
  }
  await there.delete(first);
  expect((await bench.run(id)).state).toBe("in-step");
  await holds(first, "two");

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
  const lateOne = async () => (await names()).find((key) => /late.one/i.test(key))!;
  const written = road.writes.length;
  // Where a write takes two requests, the second one was never sent.
  if (await lateOne()) expect(["in-step", "unknown"]).toContain(lost.state);
  else expect(lost.state).toBe("unknown");
  expect((await bench.run(id)).state).toBe("in-step");
  const late = await lateOne();
  await holds(late, "late");
  if (lost.state === "in-step") expect(road.writes.length).toBe(written);

  await bench.remove(path, [renamed]);
  await bench.run(id, false);
  expect(await names()).toEqual([...Object.keys(others), first, late].sort());
  // What somebody else put there was never touched.
  expect(await values()).toMatchObject(others);

  await boss.call(contract.syncs.delete, { project, sync: id, query: { remove: "true" } });
  await bench.run(id).catch(() => undefined);
  expect(await values()).toEqual(others);
}
