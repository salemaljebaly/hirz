import { contract } from "@hirz/contracts";
import { members, shares } from "@hirz/db";
import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { isUuid } from "../core/access";
import { record } from "../core/audit";
import type { Actor, OpenContextWithActor } from "../core/context";
import { done, notFound, Refusal } from "../core/errors";
import { limit } from "../core/limits";
import { type Api, open } from "../core/server";

type Row = typeof shares.$inferSelect;
const show = (row: Row) => ({
  id: row.id,
  kind: row.kind,
  title: row.title,
  viewsLeft: row.viewsLeft,
  answered: row.kind === "request" && !!row.content,
  membersOnly: row.membersOnly,
  hasPassword: !!row.passwordHash,
  expiresAt: row.expiresAt.toISOString(),
  createdAt: row.createdAt.toISOString(),
});
const visitor: Actor = {
  kind: "user",
  principal: { kind: "user", id: "visitor" },
  id: "visitor",
  name: "Somebody with the link",
  email: null,
  secondFactor: null,
  limits: null,
};
const live = and(gt(shares.expiresAt, sql`now()`), or(isNull(shares.viewsLeft), gt(shares.viewsLeft, 0)));

type Visit = Pick<OpenContextWithActor, "services" | "request"> & { actor: Actor | null };
async function find(ctx: Visit, id: string): Promise<Row> {
  await limit(ctx.services.system, `share/${ctx.request.ip}`, 60, 60);
  const [row] = isUuid(id)
    ? await ctx.services.system
        .select()
        .from(shares)
        .where(
          and(
            eq(shares.id, id),
            live,
            sql`exists (select from organizations o where o.id = ${shares.orgId} and o.state = 'open')`,
          ),
        )
    : [];
  if (!row) throw notFound("This link has ended, or it");
  return row;
}
async function mayOpen(ctx: Visit, row: Row, password: string | undefined) {
  if (row.membersOnly) {
    const [member] = ctx.actor
      ? await ctx.services.system
          .select({ id: members.id })
          .from(members)
          .where(
            and(eq(members.orgId, row.orgId), eq(members.userId, ctx.actor.principal.id), isNull(members.suspendedAt)),
          )
      : [];
    if (!member)
      throw new Refusal("not_allowed", "Only members of the organisation can open this link. Sign in first.");
  }
  if (row.passwordHash) {
    await limit(ctx.services.system, `share-password/${row.id}`, 10, 3600);
    if (!password || !(await Bun.password.verify(password, row.passwordHash)))
      throw new Refusal("not_allowed", "The password is not right.", { password: true });
  }
}
const visited = (ctx: Visit, row: Row, action: string) =>
  record(ctx.services.system, {
    orgId: row.orgId,
    actor: ctx.actor ?? visitor,
    action,
    outcome: "allowed",
    target: row.title || row.id,
    ip: ctx.request.ip,
    client: ctx.request.client,
    requestId: ctx.request.id,
  });

export function sharesModule(api: Api) {
  api.group("shares", contract.shares, {
    list: async (ctx) => {
      const rows = await ctx.tx
        .select()
        .from(shares)
        .where(and(eq(shares.createdBy, ctx.actor.principal.id), gt(shares.expiresAt, sql`now()`)))
        .orderBy(desc(shares.id))
        .limit(200);
      return { items: rows.map(show) };
    },
    create: async (ctx, { body }) => {
      const rule = ctx.org.settings.sharing;
      if (rule && body.minutes > rule.maxDays * 1440)
        throw new Refusal("rule_broken", `Links may last ${rule.maxDays} days at most here.`);
      if (rule && !rule.external && !body.membersOnly)
        throw new Refusal("rule_broken", "Links outside the organisation are switched off here.");
      const [row] = await ctx.tx
        .insert(shares)
        .values({
          orgId: ctx.org.id,
          kind: body.kind,
          title: body.title,
          content: body.content ? Buffer.from(body.content, "base64url") : null,
          passwordHash: body.password ? await Bun.password.hash(body.password) : null,
          viewsLeft: body.kind === "request" ? null : body.views,
          membersOnly: body.membersOnly,
          createdBy: ctx.actor.principal.id,
          expiresAt: new Date(Date.now() + body.minutes * 60_000),
        })
        .returning();
      ctx.note({ target: row!.id, kind: body.kind, minutes: body.minutes, views: body.views });
      return show(row!);
    },
    delete: async (ctx, { params }) => {
      const gone = isUuid(params.share)
        ? await ctx.tx
            .delete(shares)
            .where(and(eq(shares.id, params.share), eq(shares.createdBy, ctx.actor.principal.id)))
        : null;
      if (!gone?.rowCount) throw notFound("The link");
      return done;
    },
    answer: async (ctx, { params }) => {
      const [row] = isUuid(params.share)
        ? await ctx.tx
            .select()
            .from(shares)
            .where(
              and(
                eq(shares.id, params.share),
                eq(shares.createdBy, ctx.actor.principal.id),
                eq(shares.kind, "request"),
              ),
            )
        : [];
      if (!row) throw notFound("The request");
      return { content: row.content?.toString("base64url") ?? null };
    },
    peek: open(async (ctx, { params }) => show(await find(ctx, params.share))),
    open: open(async (ctx, { params, body }) => {
      const row = await find(ctx, params.share);
      if (row.kind !== "send") throw notFound("The content");
      await mayOpen(ctx, row, body.password);
      // One statement takes the view, so ten people at once cannot share the last one.
      const taken = await ctx.services.system.execute<{ content: Buffer }>(sql`
        with open as (select id, content, views_left from shares where id = ${row.id} and expires_at > now() and (views_left is null or views_left > 0) for update),
        used as (update shares s set views_left = s.views_left - 1, content = case when s.views_left = 1 then null else s.content end from open where s.id = open.id)
        select content from open`);
      const content = taken.rows[0]?.content;
      if (!content) throw notFound("This link has ended, or it");
      await visited(ctx, row, "shares.open");
      return { content: content.toString("base64url") };
    }),
    fill: open(async (ctx, { params, body }) => {
      const row = await find(ctx, params.share);
      if (row.kind !== "request") throw notFound("The request");
      await mayOpen(ctx, row, body.password);
      const saved = await ctx.services.system
        .update(shares)
        .set({ content: Buffer.from(body.content, "base64url") })
        .where(and(eq(shares.id, row.id), isNull(shares.content), gt(shares.expiresAt, sql`now()`)));
      if (!saved.rowCount) throw new Refusal("conflict", "This request was already answered.");
      await visited(ctx, row, "shares.fill");
      return done;
    }),
  });
}
