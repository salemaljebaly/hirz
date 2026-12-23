import { type Database, type Queries, serverPeople } from "@hirz/db";
import { and, eq, type SQL, sql } from "drizzle-orm";
import type { Actor } from "./context";
import { Refusal } from "./errors";

/** For statements that look at a person by id: whether whoever runs the server let them stay. */
export const notBlocked = (userId: SQL) =>
  sql`not exists (select from server_people sp where sp.user_id = ${userId} and sp.blocked_at is not null)`;

/** Nothing is done on time for an organisation that its owner closed. */
export const inUse = (orgId: SQL) =>
  sql`exists (select from organizations io where io.id = ${orgId} and io.state <> 'closed')`;

export async function runsServer(system: Queries, userId: string) {
  const [row] = await system
    .select({ id: serverPeople.userId })
    .from(serverPeople)
    .where(and(eq(serverPeople.userId, userId), eq(serverPeople.administrator, true)));
  return !!row;
}

/** Only a person in the dashboard, as themselves and with a second factor. A token never runs a server. */
export async function needServer(system: Database, actor: Actor | null, changes: boolean) {
  if (!actor) throw new Refusal("not_signed_in", "Sign in first.");
  // As themselves: whoever sees the product as another person does not get what that person has here.
  if (!actor.sessionId || actor.assumedBy || !(await runsServer(system, actor.id)))
    throw new Refusal("not_found", "There is nothing at this address.");
  if (changes && !actor.secondFactor)
    throw new Refusal("second_factor_needed", "Set up a second factor before you change something on the server.");
}

/** The first account of a new server runs it. */
export const firstRunsServer = (system: Database, userId: string) =>
  system.execute(sql`insert into server_people (user_id, administrator)
    select ${userId}, true where not exists (select from server_people where administrator)
      and ${userId} = (select id::text from auth."user" order by "createdAt", id limit 1)
    on conflict do nothing`);
