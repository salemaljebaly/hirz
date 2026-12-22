import { afterAll, beforeAll, test } from "bun:test";
import type { SyncKind } from "@hirz/contracts";
import { syncStory } from "../support/sync-story";
import { type SyncBench, syncBench } from "../support/syncs";
import { servers } from "./containers";

/** The same story as for the stand-ins, against the real thing. Needs Docker. */
const only = Bun.env.ONLY?.split(",");
let bench: SyncBench;
beforeAll(async () => {
  bench = await syncBench();
}, 30_000);
afterAll(() => bench.server.stop());

for (const [kind, start] of Object.entries(servers).filter(([kind]) => !only || only.includes(kind)))
  test(`${kind}, a real server`, async () => {
    await syncStory(bench, kind as SyncKind, await start());
  }, 240_000);
