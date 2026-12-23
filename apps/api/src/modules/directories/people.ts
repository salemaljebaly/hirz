import {
  type directories,
  type directoryPeople,
  groupMembers,
  groups,
  members,
  type Transaction,
  tokens,
} from "@hirz/db";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { record } from "../../core/audit";
import type { Services } from "../../core/context";
import { cutOffLeases } from "../../core/cut-off";
import { Refusal } from "../../core/errors";
import { slugFor } from "../../core/slug";
import { needPlace } from "../billing/size";
import { keepAnOwner } from "../organizations";
import { domainOf, makePerson, ownsDomain, personByEmail } from "../sign-in/people";

export type Directory = typeof directories.$inferSelect;
export type DirectoryPerson = typeof directoryPeople.$inferSelect;

/** A directory only speaks for people whose email domain belongs to the organisation. */
export async function personFor(tx: Transaction, { system }: Services, email: string, name: string) {
  if (!(await ownsDomain(tx, email)))
    throw new Refusal("invalid_request", `The domain ${domainOf(email)} is not verified in this organisation.`);
  return (await personByEmail(system, email)) ?? (await makePerson(system, email, name));
}

/** Somebody who left: no access, no tokens, and no open browser, from this moment on. */
export async function sendAway(tx: Transaction, services: Services, userId: string) {
  const [member] = await tx.select().from(members).where(eq(members.userId, userId));
  if (member?.role === "owner") await keepAnOwner(tx, member.id);
  await tx.update(members).set({ suspendedAt: new Date() }).where(eq(members.userId, userId));
  await tx
    .update(tokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(tokens.principalKind, "user"), eq(tokens.principalId, userId), isNull(tokens.revokedAt)));
  await cutOffLeases(services, tx);
  return () => services.system.execute(sql`delete from auth."session" where "userId"::text = ${userId}`);
}
export async function letIn(tx: Transaction, services: Services, directory: Directory, userId: string) {
  const here = and(eq(members.userId, userId), isNull(members.suspendedAt));
  if (!(await tx.$count(members, here))) await needPlace(services, tx);
  await tx
    .insert(members)
    .values({ orgId: directory.orgId, userId, role: directory.role })
    .onConflictDoUpdate({ target: [members.orgId, members.userId], set: { suspendedAt: null } });
}

/** Groups of a directory carry its name in front, so nobody changes them by hand. */
export const groupMark = (directory: Directory, id: string) => `${directory.kind}:${directory.id}:${id}`;
export async function makeGroup(tx: Transaction, directory: Directory, id: string, name: string) {
  const slug = await slugFor(
    name,
    async (candidate) => !!(await tx.select({ id: groups.id }).from(groups).where(eq(groups.slug, candidate)))[0],
  );
  const [group] = await tx
    .insert(groups)
    .values({ orgId: directory.orgId, name, slug, externalId: groupMark(directory, id) })
    .returning();
  return group!;
}
export async function removeGroup(tx: Transaction, id: string) {
  await tx.execute(sql`delete from grants where principal_kind = 'group' and principal_id = ${id}`);
  await tx.delete(groups).where(eq(groups.id, id));
}
/** Exactly these people are in the group, and nobody else. */
export async function setPeople(tx: Transaction, orgId: string, groupId: string, wanted: string[]) {
  const now = await tx.select().from(groupMembers).where(eq(groupMembers.groupId, groupId));
  const there = new Set(now.map((m) => m.principalId));
  const added = [...new Set(wanted)].filter((id) => !there.has(id));
  const gone = [...there].filter((id) => !wanted.includes(id));
  if (added.length)
    await tx
      .insert(groupMembers)
      .values(added.map((principalId) => ({ orgId, groupId, principalKind: "user" as const, principalId })))
      .onConflictDoNothing();
  if (gone.length)
    await tx
      .delete(groupMembers)
      .where(and(eq(groupMembers.groupId, groupId), inArray(groupMembers.principalId, gone)));
  return { added: added.length, removed: gone.length };
}

export const note = (
  tx: Transaction,
  directory: Directory,
  event: {
    action: string;
    target?: string | undefined;
    details?: Record<string, unknown>;
    ip?: string;
    requestId?: string;
    refused?: boolean;
  },
) =>
  record(tx, {
    orgId: directory.orgId,
    actor: {
      kind: "machine",
      principal: { kind: "machine", id: directory.id },
      id: directory.id,
      name: `${directory.name} (${directory.kind === "scim" ? "SCIM" : "GitHub"})`,
      email: null,
      secondFactor: null,
      limits: null,
    },
    action: event.action,
    outcome: event.refused ? "refused" : "allowed",
    target: event.target,
    projectId: undefined,
    ip: event.ip ?? "0.0.0.0",
    client: directory.kind,
    requestId: event.requestId ?? crypto.randomUUID(),
    details: event.details ?? {},
  });
