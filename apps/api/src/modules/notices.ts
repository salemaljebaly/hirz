import { contract, type NoticeKind } from "@hirz/contracts";
import { grants, groupMembers, members, noticeSettings, notices, type Queries, roles } from "@hirz/db";
import { can, organizationRoles } from "@hirz/permissions";
import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { Context, Services } from "../core/context";
import { done, Refusal } from "../core/errors";
import type { JobData, Jobs } from "../core/jobs";
import type { Api } from "../core/server";
import { wordsFor } from "../core/words";

export type News = {
  kind: NoticeKind;
  /** The same thing is told to the same person once. */
  about: string;
  /** Names for the sentence. Never a value. */
  data: Record<string, string>;
  page: string;
};
type Place = { orgId: string; projectId: string | null };

/** Puts it in front of each person, and sends the mail with the transaction that made it happen. */
export async function inform(
  { tx, jobs }: { tx: Queries; jobs: Jobs },
  { orgId, projectId }: Place,
  people: Iterable<string>,
  news: News,
) {
  const rows = [...new Set(people)].map((userId) => ({ orgId, projectId, userId, ...news }));
  if (!rows.length) return;
  const made = await tx.insert(notices).values(rows).onConflictDoNothing().returning({ id: notices.id });
  for (const { id } of made) await jobs.send(tx, "mail.send", { id });
}

const live = or(isNull(grants.expiresAt), sql`${grants.expiresAt} > now()`);
/** The administrators of a project, those who are it through a group included. */
export async function adminsOf(tx: Queries, projectId: string): Promise<string[]> {
  const held = await tx
    .select({ kind: grants.principalKind, id: grants.principalId })
    .from(grants)
    .where(and(eq(grants.projectId, projectId), eq(grants.role, "admin"), live));
  const idsOf = (kind: string) => held.filter((grant) => grant.kind === kind).map(({ id }) => id);
  return [...idsOf("user"), ...(await peopleIn(tx, idsOf("group")))];
}
export async function peopleIn(tx: Queries, groupIds: string[]): Promise<string[]> {
  if (!groupIds.length) return [];
  const rows = await tx
    .select({ id: groupMembers.principalId })
    .from(groupMembers)
    .where(and(inArray(groupMembers.groupId, groupIds), eq(groupMembers.principalKind, "user")));
  return rows.map(({ id }) => id);
}
export async function ownersOf(tx: Queries, orgId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: members.userId })
    .from(members)
    .where(and(eq(members.orgId, orgId), isNull(members.suspendedAt), eq(members.role, "owner")));
  return rows.map(({ id }) => id);
}
/** Members whose role lets them manage the connections of the organisation. */
export async function connectionKeepers(tx: Queries, orgId: string): Promise<string[]> {
  const own = await tx
    .select()
    .from(roles)
    .where(and(eq(roles.orgId, orgId), eq(roles.scope, "organization")));
  const slugs = [...organizationRoles, ...own]
    .filter((role) => can(role.rules, "connections.manage"))
    .map(({ slug }) => slug);
  const rows = await tx
    .select({ id: members.userId })
    .from(members)
    .where(and(eq(members.orgId, orgId), isNull(members.suspendedAt), inArray(members.role, slugs)));
  return rows.map(({ id }) => id);
}

export async function sendMail({ system, mail, settings }: Services, { id }: JobData["mail.send"]) {
  const [row] = await system.select().from(notices).where(eq(notices.id, id));
  if (!row) return;
  const { rows } = await system.execute<{ email: string; language: string | null; without: string[] | null }>(sql`
    select u.email, u.language, s.without_mail as without from auth."user" u
    join ${members} m on m.user_id = u.id::text and m.org_id = ${row.orgId} and m.suspended_at is null
    left join ${noticeSettings} s on s.user_id = m.user_id and s.org_id = m.org_id
    where u.id::text = ${row.userId}`);
  const person = rows[0];
  if (!person || person.without?.includes(row.kind)) return;
  const say = wordsFor(person.language);
  const { place, reason } = row.data;
  await mail({
    to: person.email,
    subject: say.notices[row.kind as NoticeKind](row.data),
    text: [place, reason, `${settings.HIRZ_URL}${row.page}`].filter(Boolean).join("\n\n"),
    // A second try of the same mail carries the same id, so a mail program shows it once.
    id: row.id,
  });
}

export function noticesModule(api: Api) {
  const personOf = ({ actor }: Context) => {
    if (actor.principal.kind !== "user") throw new Refusal("not_allowed", "Only a person gets notices.");
    return actor.principal.id;
  };
  const settingsOf = async (ctx: Context) => {
    const [row] = await ctx.tx
      .select()
      .from(noticeSettings)
      .where(eq(noticeSettings.userId, personOf(ctx)));
    return { withoutMail: (row?.withoutMail ?? []) as NoticeKind[] };
  };
  api.group("notices", contract.notices, {
    list: async (ctx, { query }) => {
      const mine = eq(notices.userId, personOf(ctx));
      const rows = await ctx.tx
        .select()
        .from(notices)
        .where(and(mine, query.after ? lt(notices.id, query.after) : undefined))
        .orderBy(desc(notices.id))
        .limit(query.limit + 1);
      const items = rows.slice(0, query.limit).map((row) => ({
        id: row.id,
        kind: row.kind as NoticeKind,
        data: row.data,
        page: row.page,
        at: row.createdAt.toISOString(),
        read: !!row.readAt,
      }));
      const unread = await ctx.tx.$count(notices, and(mine, isNull(notices.readAt)));
      return { items, unread, next: rows.length > query.limit ? items.at(-1)!.id : null };
    },
    read: async (ctx, { body: { ids } }) => {
      if (ids?.length === 0) return done;
      await ctx.tx
        .update(notices)
        .set({ readAt: new Date() })
        .where(
          and(eq(notices.userId, personOf(ctx)), isNull(notices.readAt), ids ? inArray(notices.id, ids) : undefined),
        );
      return done;
    },
    settings: settingsOf,
    updateSettings: async (ctx, { body: { withoutMail } }) => {
      await ctx.tx
        .insert(noticeSettings)
        .values({ orgId: ctx.org.id, userId: personOf(ctx), withoutMail })
        .onConflictDoUpdate({ target: [noticeSettings.orgId, noticeSettings.userId], set: { withoutMail } });
      ctx.note({ withoutMail });
      return { withoutMail };
    },
  });
}
