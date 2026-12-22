import { type Database, rateLimits } from "@hirz/db";
import { sql } from "drizzle-orm";
import { Refusal } from "./errors";

/** Counts in PostgreSQL, so the limit holds across every copy of the server. */
export async function limit(system: Database, key: string, max: number, seconds: number, cost = 1) {
  const until = sql`now() + ${seconds} * interval '1 second'`;
  const [row] = await system
    .insert(rateLimits)
    .values({ key, count: cost, resetsAt: until })
    .onConflictDoUpdate({
      target: rateLimits.key,
      set: {
        count: sql`case when ${rateLimits.resetsAt} <= now() then ${cost} else ${rateLimits.count} + ${cost} end`,
        resetsAt: sql`case when ${rateLimits.resetsAt} <= now() then ${until} else ${rateLimits.resetsAt} end`,
      },
    })
    .returning({
      count: rateLimits.count,
      wait: sql<number>`ceil(extract(epoch from ${rateLimits.resetsAt} - now()))::int`,
    });
  if (row && row.count > max) {
    throw new Refusal(
      "too_many_requests",
      "Too many tries. Wait a little and try again.",
      { seconds: row.wait },
      { "retry-after": String(row.wait) },
    );
  }
}
export const clearLimit = (system: Database, key: string) =>
  system.delete(rateLimits).where(sql`${rateLimits.key} = ${key}`);
