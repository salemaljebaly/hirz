import { contract } from "@hirz/contracts";
import { hashToken, newToken } from "@hirz/crypto";
import { auditEvents, tokens } from "@hirz/db";
import { and, desc, eq, gte, isNull, lt, lte } from "drizzle-orm";
import { done, notFound, Refusal } from "../core/errors";
import type { Api } from "../core/server";

const show = (row: typeof tokens.$inferSelect) => ({
  id: row.id, name: row.name, kind: row.kind, hint: row.hint, limits: row.limits, createdAt: row.createdAt.toISOString(),
  expiresAt: row.expiresAt?.toISOString() ?? null, lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
});
export const hintOf = (token: string) => `${token.slice(0, 8)}…${token.slice(-4)}`;

export function tokensModule(api: Api) {
  api.group("tokens", contract.tokens, {
    list: async (ctx) => {
      const rows = await ctx.tx.select().from(tokens)
        .where(and(eq(tokens.kind, "personal"), eq(tokens.principalId, ctx.actor.principal.id), isNull(tokens.revokedAt))).orderBy(desc(tokens.id));
      return { items: rows.map(show) };
    },
    create: async (ctx, { body }) => {
      if (!ctx.actor.sessionId || ctx.actor.assumedBy) throw new Refusal("not_allowed", "Make tokens signed in to the dashboard as yourself.");
      const token = newToken("hzp");
      const [row] = await ctx.tx.insert(tokens).values({
        orgId: ctx.org.id, kind: "personal", principalKind: "user", principalId: ctx.actor.id, name: body.name, hash: hashToken(token), hint: hintOf(token),
        limits: (body.limits as never) ?? null, expiresAt: new Date(Date.now() + body.days * 86_400_000),
      }).returning();
      ctx.note({ target: body.name, days: body.days });
      return { ...show(row!), token };
    },
    revoke: async (ctx, { params }) => {
      const gone = await ctx.tx.update(tokens).set({ revokedAt: new Date() })
        .where(and(eq(tokens.id, params.token), eq(tokens.principalId, ctx.actor.principal.id), isNull(tokens.revokedAt))).returning();
      if (!gone[0]) throw notFound("The token");
      ctx.note({ target: gone[0].name });
      return done;
    },
  });
  api.group("audit", contract.audit, {
    list: async (ctx, { query }) => {
      const rows = await ctx.tx.select().from(auditEvents).where(and(
        query.after ? lt(auditEvents.id, query.after) : undefined,
        query.actor ? eq(auditEvents.actorId, query.actor) : undefined,
        query.action ? eq(auditEvents.action, query.action) : undefined,
        query.project ? eq(auditEvents.projectId, query.project) : undefined,
        query.outcome ? eq(auditEvents.outcome, query.outcome) : undefined,
        query.from ? gte(auditEvents.at, new Date(query.from)) : undefined,
        query.to ? lte(auditEvents.at, new Date(query.to)) : undefined,
      )).orderBy(desc(auditEvents.id)).limit(query.limit + 1);
      const items = rows.slice(0, query.limit).map(({ actorKind, actorId, actorName, orgId: _, at, ...row }) => ({
        ...row, at: at.toISOString(), actor: { kind: actorKind, id: actorId, name: actorName },
      }));
      return { items, next: rows.length > query.limit ? items.at(-1)!.id : null };
    },
  });
}
