import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract, type SyncFacts, type SyncKind, syncKinds } from "@hirz/contracts";
import { standIns } from "../support/services";
import { syncStory } from "../support/sync-story";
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
  // tests/servers starts a real one.
  const elsewhere: SyncKind[] = ["hashicorp-vault"];
  expect(kinds.filter((kind) => !standIns[kind] && !elsewhere.includes(kind))).toEqual([]);
});

const factsOf = (kind: SyncKind): SyncFacts => syncKinds[kind];
// A place with a fixed set of names has a story of its own, below.
const usual = kinds.filter((kind) => standIns[kind] && !factsOf(kind).takes);
for (const kind of usual.filter((kind) => !only || only.includes(kind))) {
  test(`${factsOf(kind).title}: create, change, rename, delete, by hand, and three kinds of trouble`, async () => {
    await syncStory(bench, kind, await standIns[kind]!());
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
