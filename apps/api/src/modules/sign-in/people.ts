import {
  directoryPeople,
  domains,
  groupMembers,
  members,
  type Queries,
  type signInConnections,
  signInIdentities,
  type Transaction,
} from "@hirz/db";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { Services } from "../../core/context";
import { wrong } from "../../core/proofs";
import { needPlace } from "../billing/size";

export type Connection = typeof signInConnections.$inferSelect;
/** Who the outside system says is there. */
export type Arrival = { subject: string; email: string; name: string; groups: string[] };

export const domainOf = (email: string) => email.toLowerCase().split("@").at(-1) ?? "";
/** Only a domain that this organisation proved to own lets it speak for the people in it. */
export async function ownsDomain(tx: Transaction, email: string) {
  const [found] = await tx
    .select({ id: domains.id })
    .from(domains)
    .where(and(eq(domains.domain, domainOf(email)), isNotNull(domains.verifiedAt)));
  return !!found;
}
export async function personByEmail(db: Queries, email: string) {
  const { rows } = await db.execute<{ id: string }>(
    sql`select id::text from auth."user" where lower(email) = ${email.toLowerCase()}`,
  );
  return rows[0]?.id;
}
/** Two arrivals at the same instant end in one account. */
export async function makePerson(system: Queries, email: string, name: string) {
  await system.execute(sql`
    insert into auth."user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
    values (gen_random_uuid(), ${name || email}, ${email.toLowerCase()}, true, now(), now()) on conflict (email) do nothing`);
  return (await personByEmail(system, email))!;
}

/**
 * The person here for somebody the outside system knows. An account that
 * exists is only joined when the organisation owns the domain of its email.
 */
export async function arrive(
  tx: Transaction,
  services: Pick<Services, "system" | "settings">,
  connection: Connection,
  arrival: Arrival,
): Promise<string> {
  const { orgId } = connection;
  const { system } = services;
  const email = arrival.email.trim().toLowerCase();
  if (!arrival.subject || !/^[^\s@]+@[^\s@]+$/.test(email)) wrong("There is no email address.");
  if (!(await ownsDomain(tx, email))) wrong(`The domain ${domainOf(email)} is not verified.`);
  const [known] = await tx
    .select()
    .from(signInIdentities)
    .where(and(eq(signInIdentities.connectionId, connection.id), eq(signInIdentities.subject, arrival.subject)));
  const userId =
    known?.userId ?? (await personByEmail(system, email)) ?? (await makePerson(system, email, arrival.name));
  if (!known)
    await tx.insert(signInIdentities).values({ orgId, connectionId: connection.id, subject: arrival.subject, userId });
  const [membership] = await tx.select().from(members).where(eq(members.userId, userId));
  if (membership?.suspendedAt) wrong("This person is suspended.");
  const [gone] = await tx
    .select()
    .from(directoryPeople)
    .where(and(eq(directoryPeople.userId, userId), eq(directoryPeople.active, false)));
  if (gone) wrong("The directory says this person has left.");
  if (!membership) {
    await needPlace(services, tx);
    await tx.insert(members).values({ orgId, userId, role: connection.role }).onConflictDoNothing();
  }
  await followGroups(tx, connection, userId, arrival.groups);
  return userId;
}

/** Only groups that are on the list follow. Every other group is left as it is. */
async function followGroups(tx: Transaction, { orgId, groups }: Connection, userId: string, there: string[]) {
  if (!groups.length) return;
  const names = new Set(there.map((name) => name.toLowerCase()));
  const wanted = new Set(groups.filter(({ from }) => names.has(from.toLowerCase())).map(({ group }) => group));
  const others = groups.map(({ group }) => group).filter((group) => !wanted.has(group));
  if (wanted.size)
    await tx
      .insert(groupMembers)
      .values([...wanted].map((groupId) => ({ orgId, groupId, principalKind: "user" as const, principalId: userId })))
      .onConflictDoNothing();
  if (others.length)
    await tx
      .delete(groupMembers)
      .where(
        and(
          inArray(groupMembers.groupId, others),
          eq(groupMembers.principalKind, "user"),
          eq(groupMembers.principalId, userId),
        ),
      );
}
