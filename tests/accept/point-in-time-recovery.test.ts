import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { type Client, join, owner, refused, type TestServer, testServer } from "../support/server";

let server: TestServer;
let me: Awaited<ReturnType<typeof owner>>;
const project = "shop";
beforeAll(async () => {
  server = await testServer();
  me = await owner(server);
  await me.call(contract.projects.create, { body: { name: "Shop" } });
}, 60_000);
afterAll(() => server.stop());

const { secrets, folders } = contract;

/** A small random generator with a seed, so a failure can be repeated. */
function random(seed: number) {
  return (max: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed >> 8) % max;
  };
}
const environment = "dev";
async function snapshot() {
  const { items } = await me.call(secrets.list, {
    project,
    query: { environment, path: "/", recursive: "true", reveal: "true" },
  });
  return items.map((i) => `${i.path} ${i.name}=${i.value} ${i.comment ?? ""}`).sort();
}
const latest = async () => (await me.call(secrets.commits, { project, query: { environment, limit: 1 } })).items[0]!;

test("after 200 random writes, rolling back to any commit gives exactly the state recorded at that commit", async () => {
  const next = random(20261222);
  const paths = ["/", "/api", "/api/db", "/web"];
  const states = new Map<string, string[]>();
  for (let i = 0; i < 200; i++) {
    const path = paths[next(paths.length)]!;
    const name = `K${next(6)}`;
    const action = next(12);
    try {
      if (action < 7)
        await me.call(secrets.write, {
          project,
          body: {
            environment,
            path,
            secrets: [{ name, value: `v${next(50)}`, ...(next(4) === 0 && { comment: `c${i}` }) }],
          },
        });
      else if (action < 9) await me.call(secrets.delete, { project, body: { environment, path, names: [name] } });
      else if (action === 9)
        await me.call(secrets.write, {
          project,
          body: { environment, path, secrets: [{ name, newName: `K${next(6)}` }] },
        });
      else if (action === 10 && path !== "/")
        await me.call(folders.move, { project, body: { environment, path, to: `/m${next(3)}` } });
      else if (path !== "/") await me.call(folders.delete, { project, body: { environment, path } });
    } catch (error) {
      if (!["not_found", "already_exists"].includes((error as { code: string }).code)) throw error;
      continue;
    }
    const head = states.size || i > 0 ? await latest().catch(() => undefined) : await latest().catch(() => undefined);
    if (head) states.set(head.id, await snapshot());
  }
  expect(states.size).toBeGreaterThan(80);
  const list = [...states];
  for (let i = 0; i < 25; i++) {
    const [commit, state] = list[next(list.length)]!;
    const plan = await me.call(secrets.rollback, { project, commit, body: {} });
    expect(plan.applied).toBe(false);
    const result = await me.call(secrets.rollback, { project, commit, body: { apply: true } });
    expect(result.changes).toEqual(plan.changes);
    expect(await snapshot()).toEqual(state);
  }
}, 120_000);

test("rolling back one folder leaves the others alone", async () => {
  const put = (path: string, value: string) =>
    me.call(secrets.write, {
      project,
      body: { environment: "prod", path, secrets: [{ name: "X", value }] },
    });
  await put("/one", "1");
  const { commit } = await put("/two", "1");
  await put("/one", "2");
  await put("/two", "2");
  await me.call(secrets.rollback, {
    project,
    commit: commit!,
    body: { path: "/one", apply: true },
  });
  const { items } = await me.call(secrets.list, {
    project,
    query: { environment: "prod", path: "/", recursive: "true", reveal: "true" },
  });
  expect(items.map((i) => [i.path, i.value])).toEqual([
    ["/one", "1"],
    ["/two", "2"],
  ]);
});
void join;
void refused;

export type { Client };
