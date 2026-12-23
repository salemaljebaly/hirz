import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase, type NodePgTransaction } from "drizzle-orm/node-postgres";
import type { PgColumn } from "drizzle-orm/pg-core";
import { Pool, type PoolClient } from "pg";
import * as schema from "./schema";

/**
 * `app` answers requests and sees one organisation at a time.
 * `system` signs people in and runs jobs that cross organisations.
 */
export type DatabaseRole = "app" | "system";

export type Database = NodePgDatabase<typeof schema> & { $client: Pool };
export type Transaction = NodePgTransaction<typeof schema, any>;
export type Queries = Database | Transaction;

/**
 * A machine that dies says no goodbye, and a question to it would wait for a
 * quarter of an hour. These are longer than the database itself lets one run.
 */
export const patience = { keepAlive: true, connectionTimeoutMillis: 10_000, query_timeout: 40_000 };

export function connect(url: string, role: DatabaseRole, max = 10): Database {
  const pool = new Pool({
    connectionString: url,
    max,
    ...patience,
    // The owner connects, then gives its rights up before the first query.
    options: `-c role=hirz_${role} -c statement_timeout=30000 -c idle_in_transaction_session_timeout=30000`,
    application_name: `hirz-${role}`,
  });
  // Without a listener, a connection the database closes would stop the process. The pool only
  // listens to those that rest. Whoever has one out learns of it from their next query.
  pool.on("error", () => {});
  pool.on("connect", (client) => void client.on("error", () => {}));
  const over = (client: Pool | PoolClient) => drizzle({ client, schema, casing: "snake_case" }) as Database;
  return Object.assign(over(pool), { transaction: transactions(pool, over) });
}

/**
 * Drizzle's own keeps a connection forever when the database goes away just
 * as a transaction begins, and after ten of those nothing answers any more.
 */
function transactions(pool: Pool, over: (client: PoolClient) => Database): Database["transaction"] {
  const known = new WeakMap<PoolClient, Database>();
  return async (work, options) => {
    const client = await pool.connect();
    const db = known.get(client) ?? over(client);
    known.set(client, db);
    let refused: unknown;
    try {
      const result = await db.transaction(
        (tx) =>
          work(tx).catch((error) => {
            refused = error;
            throw error;
          }),
        options,
      );
      client.release();
      return result;
    } catch (error) {
      // When its beginning or its end failed, nobody knows in which state the connection is.
      client.release(error !== refused);
      throw error;
    }
  };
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
/**
 * The database is away, starts, or another member takes over; or two requests
 * waited for each other and this one gave way. A moment later it works.
 */
export function willPass(error: unknown): boolean {
  if (/^(08|57P|25006|40001|40P01|53300|55P03)/.test(violated(error)?.code ?? "")) return true;
  for (let at: any = error; at; at = at.cause)
    if (
      ["ECONNREFUSED", "ECONNRESET", "EPIPE", "ETIMEDOUT", "EHOSTUNREACH", "ENOTFOUND", "EAI_AGAIN"].includes(
        at.code,
      ) ||
      /^(Connection terminated|timeout exceeded when trying to connect|Query read timeout)/.test(at.message)
    )
      return true;
  return false;
}
export const isDuplicate = (error: unknown) => violated(error)?.code === "23505";

/**
 * A column of the outer query, for use inside a subquery that is written by
 * hand. Drizzle leaves the table away in the list of fields, and then `id`
 * silently means the id of the inner table.
 */
export const outer = (column: PgColumn) => sql`${column.table}.${sql.identifier(snake(column.name))}`;
const snake = (name: string) => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
