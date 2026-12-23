import { createHash } from "node:crypto";
import { join } from "node:path";
import { version } from "@hirz/config";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { violated, willPass } from "./client";
import securitySql from "./security.sql" with { type: "text" };

const LOCK = 7_266_811;
/** Changes something else that lives in the same database. What it returns are its rights. */
export type Step = (client: Client) => Promise<string>;

/**
 * Brings the database to this version while others use it. Two servers that
 * start together take turns, and one that finds nothing to do locks nothing.
 */
export async function migrateDatabase(
  url: string,
  after: Step[] = [],
  migrationsFolder = join(import.meta.dir, "../migrations"),
) {
  const client = await opened(url);
  try {
    await client.query("select pg_advisory_lock($1)", [LOCK]);
    const found = await client.query("show server_version_num");
    if (Number(found.rows[0].server_version_num) < 180_000) throw new Error("Hirz needs PostgreSQL 18 or newer.");
    // An older server that starts again beside a newer one leaves everything as the newer one made it.
    const [done, own] = [await stateOf(client), readMigrationFiles({ migrationsFolder }).length];
    if (done && (done.migrations > own || Bun.semver.order(done.version, version) > 0)) return;
    // Both come with PostgreSQL, and any owner of a database may turn them on.
    await client.query("create extension if not exists pg_trgm; create extension if not exists btree_gin");
    await withoutWaiting(client, () => migrate(drizzle({ client }), { migrationsFolder }));
    const rights = [securitySql];
    for (const step of after) rights.push(await step(client));
    const tables = await client.query(
      "select c.oid::regclass::text as name from pg_class c where c.relkind in ('r', 'p') and c.relnamespace::regnamespace::text !~ '^(pg_|information_schema)' order by 1",
    );
    const mark = createHash("sha256")
      .update(JSON.stringify([rights, tables.rows]))
      .digest("hex");
    if (done?.mark === mark) return;
    // Table by table, because a lock on all of them at once meets whoever holds one and waits for another.
    for (const text of rights)
      for (const part of text.split(/^-- next$/m))
        for (const name of part.includes("{table}") ? await ownTables(client) : [""])
          await withoutWaiting(client, () => client.query(part.replaceAll("{table}", name)));
    const state = JSON.stringify({ version, migrations: own, mark } satisfies State);
    await client.query(`comment on function current_org() is '${state}'`);
  } finally {
    await client.end();
  }
}

/** On a new machine the database starts at the same time, and needs longer. */
async function opened(url: string) {
  for (const end = Date.now() + 120_000; ; await Bun.sleep(1000)) {
    const client = new Client({
      connectionString: url,
      application_name: "hirz-migrate",
      connectionTimeoutMillis: 10_000,
    });
    // One that is lost says so to whoever asks next.
    client.on("error", () => {});
    try {
      await client.connect();
      return client;
    } catch (error) {
      if (Date.now() > end || !willPass(error)) throw error;
    }
  }
}

type State = { version: string; migrations: number; mark: string };
async function stateOf(client: Client): Promise<State | undefined> {
  const { rows } = await client.query("select obj_description(to_regprocedure('current_org()')) as state");
  const text = rows[0]?.state as string | null;
  return text?.startsWith("{") ? JSON.parse(text) : undefined;
}
async function ownTables(client: Client): Promise<string[]> {
  const { rows } = await client.query("select tablename as name from pg_tables where schemaname = 'public' order by 1");
  return rows.map((row) => row.name);
}

/**
 * Whoever waits for a table makes everybody behind it wait too. So this
 * waits for a second, lets the others through and asks again.
 */
async function withoutWaiting(client: Client, work: () => Promise<unknown>) {
  for (let attempt = 1; ; attempt++) {
    await client.query("set lock_timeout = '1s'");
    try {
      await work();
      return;
    } catch (error) {
      if (attempt > 60 || !["55P03", "40P01"].includes(violated(error)?.code ?? "")) throw error;
    } finally {
      await client.query("set lock_timeout = 0");
    }
    await Bun.sleep(200 + Math.random() * 800);
  }
}
