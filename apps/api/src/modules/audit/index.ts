import { type AnswerInput, contract, type StreamKind, streamSettings } from "@hirz/contracts";
import { auditStreams, auditWaiting } from "@hirz/db";
import { asc, eq, sql } from "drizzle-orm";
import type { Context } from "../../core/context";
import { done, notFound } from "../../core/errors";
import { keepHidden, openHidden, readSettingsOf, sealHidden, split } from "../../core/hidden";
import type { Api } from "../../core/server";
import { exportEvents, findEvents } from "./events";
import { type Stream, sendTo } from "./streams";

export function auditModule(api: Api) {
  const { services } = api;
  const show = async (ctx: Context, row: Stream): Promise<AnswerInput<typeof contract.audit.createStream>> => ({
    id: row.id,
    kind: row.kind as StreamKind,
    name: row.name,
    settings: row.settings,
    hasSecret: !!row.sealed,
    paused: !!row.pausedAt,
    waiting: await ctx.tx.$count(auditWaiting, eq(auditWaiting.streamId, row.id)),
    sentAt: row.sentAt?.toISOString() ?? null,
    failingSince: row.failingSince?.toISOString() ?? null,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
  });
  const streamOf = async (ctx: Context, id: string) => {
    const [row] = await ctx.tx.select().from(auditStreams).where(sql`${auditStreams.id}::text = ${id}`).for("update");
    if (!row) throw notFound("The stream");
    return row;
  };

  api.group("audit", contract.audit, {
    list: async (ctx, { query: { limit, ...query } }) => {
      const found = await findEvents(services.system, ctx.org.id, query, limit + 1);
      const items = found.slice(0, limit);
      return { items, next: found.length > limit ? items.at(-1)!.id : null };
    },
    export: async (ctx, { query }) => {
      ctx.note({ ...query });
      return exportEvents(services.system, ctx.org.id, query);
    },
    streams: async (ctx) => {
      const items = [];
      for (const row of await ctx.tx.select().from(auditStreams).orderBy(asc(auditStreams.name)))
        items.push(await show(ctx, row));
      return { items };
    },
    createStream: async (ctx, { body }) => {
      const id = Bun.randomUUIDv7();
      const type = streamSettings[body.kind];
      const { shown, hidden } = split(type, readSettingsOf(type, body.settings));
      const sealed = await sealHidden(services, ctx.tx, ctx.org.id, id, hidden);
      const [row] = await ctx.tx
        .insert(auditStreams)
        .values({ id, orgId: ctx.org.id, kind: body.kind, name: body.name, settings: shown, sealed })
        .returning();
      ctx.note({ target: body.name, kind: body.kind, settings: shown });
      return show(ctx, row!);
    },
    updateStream: async (ctx, { params, body: { name, settings, paused } }) => {
      const old = await streamOf(ctx, params.stream);
      const type = streamSettings[old.kind as StreamKind];
      let next = {};
      if (settings) {
        const now = await openHidden(services, ctx.tx, ctx.org.id, old);
        const { shown, hidden } = split(type, readSettingsOf(type, keepHidden(type, old.settings, now, settings)));
        next = { settings: shown, sealed: await sealHidden(services, ctx.tx, ctx.org.id, old.id, hidden) };
      }
      const [row] = await ctx.tx
        .update(auditStreams)
        .set({
          ...next,
          ...(name && { name }),
          ...(paused !== undefined && { pausedAt: paused ? (old.pausedAt ?? new Date()) : null }),
          // Whoever changed something wants to see at once whether it helped.
          nextTryAt: null,
          failures: 0,
        })
        .where(eq(auditStreams.id, old.id))
        .returning();
      ctx.note({ target: old.name, ...(name && { name }), ...(paused !== undefined && { paused }), ...next });
      if (!paused) await services.jobs.send(ctx.tx, "audit.deliver", {});
      return show(ctx, row!);
    },
    testStream: async (ctx, { params }) => {
      const row = await streamOf(ctx, params.stream);
      ctx.note({ target: row.name });
      await sendTo(services, row, [
        {
          id: Bun.randomUUIDv7(),
          at: new Date().toISOString(),
          projectId: null,
          actor: { kind: ctx.actor.kind, id: ctx.actor.id, name: ctx.actor.name },
          onBehalfOf: null,
          action: "audit.testStream",
          outcome: "allowed",
          target: row.name,
          ip: ctx.request.ip,
          client: ctx.request.client,
          requestId: ctx.request.id,
          details: { test: true },
        },
      ]);
      return done;
    },
    deleteStream: async (ctx, { params }) => {
      const row = await streamOf(ctx, params.stream);
      await ctx.tx.delete(auditStreams).where(eq(auditStreams.id, row.id));
      ctx.note({ target: row.name });
      return done;
    },
  });
}
