import { expect } from "bun:test";
import { type Answer, contract, type MigrationKind } from "@hirz/contracts";
import { sql } from "drizzle-orm";
import type { StandIn } from "./services/stand-in";
import type { SyncBench } from "./syncs";

export type Report = Answer<typeof contract.migrations.compare>;
/** Where each value is here, and what an application reads: `dev:/api/URL`. */
export type Expected = Record<string, string>;

/** The number of rows in every table. A look has to leave them as they are, the audit log aside. */
export async function rowCounts({ server }: Pick<SyncBench, "server">) {
  const tables = (await server.services.system.execute(
    sql`select tablename as name from pg_tables where schemaname = 'public' order by 1`,
  )) as unknown as { name: string }[] | { rows: { name: string }[] };
  const list = Array.isArray(tables) ? tables : tables.rows;
  const counts: Record<string, number> = {};
  for (const { name } of list)
    if (!/^audit|sessions?$/.test(name))
      counts[name] = await server.services.system.$count(sql.identifier(name) as never);
  return counts;
}
export async function readAll({ boss }: Pick<SyncBench, "boss">, project: string) {
  const { environments } = await boss.call(contract.projects.get, { project });
  const result: Expected = {};
  for (const { slug: environment } of environments) {
    const query = { environment, path: "/", recursive: true, reveal: true, resolve: true };
    const { items } = await boss.call(contract.secrets.list, { project, query });
    for (const { path, name, value } of items)
      result[`${environment}:${path === "/" ? "" : path}/${name}`] = value ?? "(hidden)";
  }
  return result;
}
export const kindsOf = (report: Report) =>
  report.leftovers.map(({ kind, name, where, count }) => [kind, name, where, count].filter(Boolean).join(" ")).sort();

/** Look, write, and do it again. Every source goes through this. */
export async function moveStory(
  bench: SyncBench,
  kind: MigrationKind,
  source: Record<string, unknown>,
  stand: Pick<StandIn, "connection"> | undefined,
  expected: Expected,
) {
  const { boss } = bench;
  const connection = stand && (await bench.connect(stand)).id;
  const name = `Moved ${crypto.randomUUID().slice(0, 8)}`;
  const body = { kind, source, ...(connection && { connection }) };

  const before = await rowCounts(bench);
  const seen = await boss.call(contract.migrations.compare, { body: { ...body, to: { name } } });
  expect(await rowCounts(bench)).toEqual(before);
  expect(seen).toMatchObject({ written: false, project: { name, isNew: true } });
  const total = Object.keys(expected).length;
  const sum = (report: Report, field: "there" | "create" | "update" | "keep" | "same") =>
    report.environments.reduce((all, one) => all + one[field], 0);
  expect([sum(seen, "there"), sum(seen, "create")]).toEqual([total, total]);

  const written = await boss.call(contract.migrations.write, { body: { ...body, to: { name }, id: seen.id } });
  expect(written).toMatchObject({ written: true, requests: [], leftovers: seen.leftovers });
  for (const { check, there } of written.environments) {
    expect(check).toMatchObject({ matches: true, there: { count: there }, here: { count: there } });
    expect(check!.there).toEqual(check!.here);
  }
  const project = written.project.slug;
  expect(await readAll(bench, project)).toEqual(expected);

  // The second time there is nothing to do, and nothing is done.
  const now = await rowCounts(bench);
  const again = await boss.call(contract.migrations.write, { body: { ...body, to: { project } } });
  expect([sum(again, "same"), sum(again, "create"), sum(again, "update"), sum(again, "keep")]).toEqual([
    total,
    0,
    0,
    0,
  ]);
  expect([again.changes, again.folders, again.imports]).toEqual([[], 0, 0]);
  expect(again.environments.map(({ check }) => check)).toEqual(written.environments.map(({ check }) => check));
  expect(await rowCounts(bench)).toEqual(now);
  return { seen, project, connection };
}
