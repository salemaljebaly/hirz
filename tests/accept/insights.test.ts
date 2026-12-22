import { expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { sql } from "drizzle-orm";
import { join, owner, testServer } from "../support/server";

const { insights, projects, secrets, organizations } = contract;

test("every number equals a count made directly from the tables", async () => {
  const server = await testServer();
  const boss = await owner(server, "Boss");
  const run = async <T extends Record<string, unknown>>(text: ReturnType<typeof sql>) =>
    (await server.database.system.execute<T>(text)).rows;
  const { id } = await boss.call(projects.create, { body: { name: "Shop" } });
  await boss.call(projects.create, { body: { name: "Noise" } });
  const write = (project: string, environment: string, values: Record<string, string>, path = "/") =>
    boss.call(secrets.write, {
      project,
      body: { environment, path, secrets: Object.entries(values).map(([name, value]) => ({ name, value })) },
    });
  await write("shop", "dev", { A: "same", B: "same", C: "own", EMPTY: "", EMPTY_TOO: "" });
  await write("shop", "prod", { A: "same", B: "other", D: "other" });
  await write("noise", "dev", { A: "same", X: "x" });
  await boss.call(secrets.list, { project: "shop", query: { environment: "prod", reveal: true } });
  await boss.call(secrets.get, { project: "shop", name: "C", query: { environment: "dev", reveal: true } });
  await boss.call(secrets.list, { project: "shop", query: { environment: "dev" } });
  await Bun.sleep(200);
  await run(
    sql`update secrets set updated_at = now() - interval '100 days' where project_id = ${id} and name in ('A', 'D')`,
  );

  const got = await boss.call(insights.project, { project: "shop", query: {} });
  const live = sql`from secrets where project_id = ${id} and deleted_at is null and owner_id is null`;
  const count = async (more: ReturnType<typeof sql>) =>
    (await run<{ n: number }>(sql`select count(*)::int as n ${live} and ${more}`))[0]!.n;
  expect(got.secrets).toBe(await count(sql`true`));
  expect(got.stale.count).toBe(await count(sql`updated_at < now() - interval '90 days'`));
  expect(got.stale.count).toBe(3);
  expect(got.neverRead.count).toBe(await count(sql`last_read_at is null`));
  expect(got.neverRead.items.map((i) => i.name).sort()).toEqual(["A", "B", "EMPTY", "EMPTY_TOO"]);
  // Two empty values are not a repeated secret.
  expect(got.repeated).toMatchObject({ values: 2, secrets: 5 });
  expect(got.repeated.items.map((g) => g.map((i) => `${i.environment}/${i.name}`).sort())).toEqual([
    ["dev/A", "dev/B", "prod/A"],
    ["prod/B", "prod/D"],
  ]);
  const today = new Date().toISOString().slice(0, 10);
  expect(got.volume).toHaveLength(30);
  expect(got.volume.at(-1)!.day).toBe(today);
  const [direct] = await run<{ reads: number; refused: number; changes: number }>(sql`select
    (select count(*)::int from audit_events where project_id = ${id} and action in ('secrets.list', 'secrets.get') and outcome = 'allowed') as reads,
    (select count(*)::int from audit_events where project_id = ${id} and outcome = 'refused') as refused,
    (select count(*)::int from commits where project_id = ${id}) as changes`);
  const sum = (name: "reads" | "changes" | "refused") => got.volume.reduce((all, one) => all + one[name], 0);
  expect({ reads: sum("reads"), refused: sum("refused"), changes: sum("changes") }).toEqual(direct!);
  expect(got.readers).toEqual([{ kind: "user", id: boss.person.id, name: "Boss", reads: 2 }]);

  // Somebody who sees only one environment gets the numbers of that one, and learns of no equal value they cannot read.
  await boss.call(organizations.createRole, {
    body: {
      scope: "project",
      slug: "dev-names",
      name: "Names in dev",
      rules: [
        { effect: "allow", actions: ["project.read"] },
        { effect: "allow", actions: ["secrets.list"], environments: ["dev"] },
      ],
    },
  });
  const kim = await join(server, boss, "Kim");
  await boss.call(projects.grant, {
    project: "shop",
    body: { principal: { kind: "user", id: kim.person.id }, role: "dev-names" },
  });
  const less = await kim.call(insights.project, { project: "shop", query: {} });
  expect(less).toMatchObject({ secrets: 5, repeated: { values: 0, secrets: 0, items: [] }, readers: [] });
  await server.stop();
});
