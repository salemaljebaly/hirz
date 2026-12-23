import { leases, type Queries } from "@hirz/db";
import { eq } from "drizzle-orm";
import type { Services } from "./context";

/**
 * Somebody lost their access, or a place is gone. Credentials that were made
 * for them end now, and not when the next sweep comes by.
 */
export async function cutOffLeases({ jobs }: Pick<Services, "jobs">, tx: Queries) {
  if (await tx.$count(leases, eq(leases.state, "active"))) await jobs.send(tx, "leases.sweep", {});
}
