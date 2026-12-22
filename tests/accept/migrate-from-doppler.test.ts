import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { kindsOf, moveStory } from "../support/moves";
import { doppler } from "../support/services/doppler";
import { type SyncBench, syncBench } from "../support/syncs";

let bench: SyncBench;
beforeAll(async () => {
  bench = await syncBench();
}, 30_000);
afterAll(() => bench.server.stop());

const many = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`config_${i}`, i]));
const shop = () =>
  doppler({
    environments: [
      { id: "dev", name: "Development" },
      { id: "prd", name: "Production" },
    ],
    configs: [
      {
        name: "dev",
        environment: "dev",
        root: true,
        secrets: {
          HOST: { raw: "localhost", note: "Only here" },
          PORT: { raw: "3000" },
          URL: { raw: "http://${HOST}:${PORT}", computed: "http://localhost:3000" },
          PRICE: { raw: "${NOTHING}" },
        },
      },
      {
        name: "dev_ada",
        environment: "dev",
        root: false,
        secrets: {
          HOST: { raw: "ada.local", note: "" },
          PORT: { raw: "3000" },
          URL: { raw: "http://${HOST}:${PORT}", computed: "http://ada.local:3000" },
          PRICE: { raw: "${NOTHING}" },
        },
      },
      {
        name: "prd",
        environment: "prd",
        root: true,
        secrets: {
          FROM_DEV: { raw: "${dev.PORT}", computed: "3000" },
          FROM_SELF: { raw: "${shop.prd.PLAIN}", computed: "plain" },
          FROM_OTHER: { raw: "${billing.prd.KEY}!", computed: "their key!" },
          PLAIN: { raw: "plain" },
          HIDDEN: { raw: null, computed: null },
        },
      },
      ...Object.keys(many).map((name) => ({
        name,
        environment: "dev",
        root: false,
        secrets: { HOST: { raw: "localhost" }, PORT: { raw: "3000" } },
      })),
    ],
  });

test("counts and checksums match on both sides, and a second run changes nothing", async () => {
  const stand = shop();
  Object.assign(bench.road.routes, stand.routes);
  const connection = await bench.connect(stand);
  expect(connection.account).toBe("hirz (Acme)");
  const choices = { kind: "doppler" as const, connection: connection.id, field: "project" };
  expect(await bench.boss.call(contract.migrations.choices, { body: choices })).toEqual({
    items: [{ value: "shop", label: "shop" }],
  });
  const { seen, project } = await moveStory(bench, "doppler", { project: "shop" }, stand, {
    "dev:/HOST": "localhost",
    "dev:/PORT": "3000",
    "dev:/URL": "http://localhost:3000",
    "dev:/PRICE": "${NOTHING}",
    // Only what differs from the root is written. The rest comes over the import.
    "dev-ada:/HOST": "ada.local",
    "dev-ada:/URL": "http://ada.local:3000",
    "prd:/FROM_DEV": "3000",
    "prd:/FROM_SELF": "plain",
    "prd:/FROM_OTHER": "their key!",
    "prd:/PLAIN": "plain",
  });
  expect(kindsOf(seen)).toEqual([
    "hidden-value prd:/HIDDEN",
    "machine server prd",
    "member ada",
    "reference prd:/FROM_OTHER",
    "webhook hooks.example.com",
  ]);
  // More than one page of configs.
  expect(seen.environments).toHaveLength(153);
  expect(seen.imports).toBe(151);
  const query = { environment: "dev-ada", reveal: true, resolve: true };
  const { items } = await bench.boss.call(contract.secrets.list, { project, query });
  expect(Object.fromEntries(items.map(({ name, value }) => [name, value]))).toEqual({
    HOST: "ada.local",
    PORT: "3000",
    PRICE: "${NOTHING}",
    URL: "http://ada.local:3000",
  });
}, 60_000);
