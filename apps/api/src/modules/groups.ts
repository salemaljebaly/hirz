import { type AnswerInput, contract } from "@hirz/contracts";
import { groupMembers, groups, outer } from "@hirz/db";
import { and, eq, sql } from "drizzle-orm";
import { isUuid } from "../core/access";
import type { Context } from "../core/context";
import { done, notFound, Refusal } from "../core/errors";
import { mayGive, mayHandOver, organizationRole } from "../core/give";
import type { Api } from "../core/server";
import { slugFor } from "../core/slug";
import { needPrincipal } from "./projects";

type Shown = AnswerInput<typeof contract.groups.create>;
type Row = typeof groups.$inferSelect;
const show = ({ externalId, createdAt, id, name, slug, role }: Row, members: number): Shown => ({
  id,
  name,
  slug,
  role,
  members,
  managedBy: externalId?.split(":")[0] ?? null,
  createdAt: createdAt.toISOString(),
});
const size = sql<number>`(select count(*)::int from group_members m where m.group_id = ${outer(groups.id)})`;

export async function groupOf(ctx: Pick<Context, "tx">, idOrSlug: string) {
  const [found] = await ctx.tx
    .select({ row: groups, members: size })
    .from(groups)
    .where(isUuid(idOrSlug) ? eq(groups.id, idOrSlug) : eq(groups.slug, idOrSlug))
    .for("update");
  if (!found) throw notFound("The group");
  return found;
}
const handOver = (ctx: Context, row: Row) => mayHandOver(ctx, { kind: "group", id: row.id, role: row.role });
/** A directory would undo it at its next message, so it is refused here. */
const ownList = (row: Row) => {
  if (row.externalId)
    throw new Refusal("protected", "Another system decides who is in this group. Change it there.", {
      managedBy: row.externalId.split(":")[0],
    });
};

export function groupsModule(api: Api) {
  api.group("groups", contract.groups, {
    list: async (ctx, { query }) => {
      const like = query.search && `%${query.search.replace(/[%_\\]/g, "\\$&")}%`;
      const rows = await ctx.tx
        .select({ row: groups, members: size })
        .from(groups)
        .where(like ? sql`${groups.name} ilike ${like}` : undefined)
        .orderBy(groups.name);
      return { items: rows.map(({ row, members }) => show(row, members)) };
    },
    create: async (ctx, { body }) => {
      if (body.role) mayGive(ctx, (await organizationRole(ctx.tx, body.role)).rules, "organization");
      const slug =
        body.slug ??
        (await slugFor(
          body.name,
          async (candidate) =>
            !!(
              await ctx.tx.select({ id: groups.id }).from(groups).where(eq(groups.slug, candidate))
            )[0],
        ));
      const [row] = await ctx.tx
        .insert(groups)
        .values({ orgId: ctx.org.id, name: body.name, slug, role: body.role })
        .returning();
      ctx.note({ target: slug, role: body.role });
      return show(row!, 0);
    },
    update: async (ctx, { params, body }) => {
      const { row, members } = await groupOf(ctx, params.group);
      for (const role of [row.role, body.role])
        if (body.role !== undefined && role) mayGive(ctx, (await organizationRole(ctx.tx, role)).rules, "organization");
      const [next] = await ctx.tx.update(groups).set(body).where(eq(groups.id, row.id)).returning();
      ctx.note({ target: row.slug, ...body });
      return show(next!, members);
    },
    delete: async (ctx, { params }) => {
      const { row } = await groupOf(ctx, params.group);
      await handOver(ctx, row);
      await ctx.tx.execute(sql`delete from grants where principal_kind = 'group' and principal_id = ${row.id}`);
      await ctx.tx.delete(groups).where(eq(groups.id, row.id));
      ctx.note({ target: row.slug });
      return done;
    },
    members: async (ctx, { params, query }) => {
      const { row } = await groupOf(ctx, params.group);
      const { rows } = await ctx.tx.execute<{
        kind: "user" | "machine";
        id: string;
        name: string;
        email: string | null;
      }>(sql`
        select m.principal_kind as kind, m.principal_id as id, coalesce(u.name, x.name, '—') as name, u.email
        from group_members m
        left join auth."user" u on m.principal_kind = 'user' and u.id::text = m.principal_id
        left join machines x on m.principal_kind = 'machine' and x.id::text = m.principal_id
        where m.group_id = ${row.id} and m.principal_id > ${query.after ?? ""}
        order by m.principal_id limit ${query.limit + 1}`);
      const items = rows.slice(0, query.limit);
      return { items, next: rows.length > query.limit ? items.at(-1)!.id : null };
    },
    add: async (ctx, { params, body }) => {
      const { row } = await groupOf(ctx, params.group);
      ownList(row);
      await handOver(ctx, row);
      await needPrincipal(ctx, body);
      await ctx.tx
        .insert(groupMembers)
        .values({ orgId: ctx.org.id, groupId: row.id, principalKind: body.kind, principalId: body.id })
        .onConflictDoNothing();
      ctx.note({ target: row.slug, added: `${body.kind} ${body.id}` });
      return done;
    },
    remove: async (ctx, { params }) => {
      const { row } = await groupOf(ctx, params.group);
      ownList(row);
      await handOver(ctx, row);
      const gone = await ctx.tx
        .delete(groupMembers)
        .where(
          and(
            eq(groupMembers.groupId, row.id),
            eq(groupMembers.principalKind, params.kind as "user"),
            eq(groupMembers.principalId, params.principal),
          ),
        );
      if (!gone.rowCount) throw notFound("The member of the group");
      ctx.note({ target: row.slug, removed: `${params.kind} ${params.principal}` });
      return done;
    },
  });
}
