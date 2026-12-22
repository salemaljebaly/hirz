import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import securitySql from "./security.sql" with { type: "text" };

const LOCK = 7_266_811;

/** Brings the database to this version. Two servers that start together take turns. */
export async function migrateDatabase(
  url: string,
  after: ((client: Client) => Promise<void>)[] = [],
  migrationsFolder = join(import.meta.dir, "../migrations"),
) {
  const client = new Client({ connectionString: url, application_name: "hirz-migrate" });
  await client.connect();
  try {
    await client.query("select pg_advisory_lock($1)", [LOCK]);
    const version = await client.query("show server_version_num");
    if (Number(version.rows[0].server_version_num) < 180_000) throw new Error("Hirz needs PostgreSQL 18 or newer.");
    // Both come with PostgreSQL, and any owner of a database may turn them on.
    await client.query("create extension if not exists pg_trgm; create extension if not exists btree_gin");
    await migrate(drizzle({ client }), { migrationsFolder });
    await client.query(securitySql);
    for (const step of after) await step(client);
  } finally {
    await client.end();
  }
}
