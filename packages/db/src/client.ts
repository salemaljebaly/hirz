import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase, type NodePgTransaction } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

/**
 * `app` answers requests and sees one organisation at a time.
 * `system` signs people in and runs jobs that cross organisations.
 */
export type DatabaseRole = "app" | "system";

export type Database = NodePgDatabase<typeof schema> & { $client: Pool };
export type Transaction = NodePgTransaction<typeof schema, any>;
export type Queries = Database | Transaction;

export function connect(url: string, role: DatabaseRole, max = 10): Database {
  const pool = new Pool({
    connectionString: url,
    max,
    // The owner connects, then gives its rights up before the first query.
    options: `-c role=hirz_${role} -c statement_timeout=30000 -c idle_in_transaction_session_timeout=30000`,
    application_name: `hirz-${role}`,
  });
  // Without a listener, a connection the database closes would stop the process.
  pool.on("error", () => {});
  return drizzle({ client: pool, schema, casing: "snake_case" }) as Database;
}

/** Runs work as one organisation. Every query inside sees only its rows. */
export function inOrganization<T>(db: Database, orgId: string, work: (tx: Transaction) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('hirz.org_id', ${orgId}, true)`);
    return work(tx as Transaction);
  });
}

/** The database's own code for "this already exists". Drizzle wraps the original error. */
export function violated(error: unknown): { code: string; constraint: string } | undefined {
  for (let at: any = error; at; at = at.cause) {
    if (typeof at.code === "string" && /^[0-9A-Z]{5}$/.test(at.code))
      return { code: at.code, constraint: at.constraint ?? "" };
  }
}
export const isDuplicate = (error: unknown) => violated(error)?.code === "23505";
