import { randomBytes } from "node:crypto";
import { type AnswerInput, contract, type Language, type WebhookKind, webhookSettings } from "@hirz/contracts";
import { environments, isDuplicate, webhooks, webhookTries } from "@hirz/db";
import { matches } from "@hirz/permissions";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { refuse } from "../../core/access";
import type { Context } from "../../core/context";
import { done, notFound, Refusal } from "../../core/errors";
import { byActor } from "../../core/events";
import { keepHidden, openHidden, readSettingsOf, sealHidden, split } from "../../core/hidden";
import type { Api } from "../../core/server";
import { patient, toRefusal } from "../connections";
import { sendTo, type WebhookRow } from "./deliver";
import { Live } from "./live";
import { eventsAfter, eventsBefore, type Filter, forgotten, lastEvent, showEvent, visible, wanted } from "./read";
import { membersAmong, needMembers, type Signing } from "./send";
import { streamEvents } from "./stream";

const newKey = () => `whsec_${randomBytes(32).toString("base64")}`;

export function eventsModule(api: Api) {
  const { services } = api;
  const live = new Live(services);
  services.closing.push(() => live.stop());

  const show = async (ctx: Context, row: WebhookRow): Promise<AnswerInput<typeof contract.webhooks.update>> => ({
    id: row.id,
    kind: row.kind as WebhookKind,
    name: row.name,
    language: row.language as Language,
    settings: row.settings,
    hasSecret: !!row.sealed,
    events: row.events,
    environments: row.environments,
    path: row.path,
    paused: !!row.pausedAt,
    waiting: (await eventsAfter(ctx.tx, row.projectId, row.position, 1000)).filter((event) => wanted(event, row))
      .length,
    sentAt: row.sentAt?.toISOString() ?? null,
    failingSince: row.failingSince?.toISOString() ?? null,
    nextTryAt: row.nextTryAt?.toISOString() ?? null,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
  });
  const webhookOf = async (ctx: Context, id: string, lock = true) => {
    const query = ctx.tx
      .select()
      .from(webhooks)
      .where(and(eq(webhooks.projectId, ctx.project.row.id), sql`${webhooks.id}::text = ${id}`));
    const [row] = await (lock ? query.for("update") : query);
    if (!row) throw notFound("The webhook");
    return row;
  };
  /** Nobody sends names out that they cannot see themselves. */
  const needNames = async (ctx: Context, filter: Pick<Filter, "environments" | "path">) => {
    const rows = await ctx.tx
      .select({ slug: environments.slug })
      .from(environments)
      .where(eq(environments.projectId, ctx.project.row.id));
    const path = filter.path.replace(/\/\*\*$/, "") || "/";
    for (const { slug } of rows)
      if (!filter.environments.length || filter.environments.some((e) => matches(e, slug)))
        if (!ctx.project.can("secrets.list", { environment: slug, path }))
          refuse("secrets.list", { environment: slug, path });
  };
  const check = async (ctx: Context, kind: WebhookKind, settings: Record<string, unknown>) => {
    if (kind !== "email") return;
    const { to } = settings as { to: string[] };
    needMembers(to, await membersAmong(services, ctx.org.id, to));
  };
  const seal = (ctx: Context, id: string, hidden: Record<string, unknown>, signing: Signing | undefined) =>
    sealHidden(services, ctx.tx, ctx.org.id, id, { ...hidden, ...(signing && { signing }) });
  const sameName = (error: unknown): never => {
    if (isDuplicate(error)) throw new Refusal("already_exists", "There is a webhook with this name.");
    throw error;
  };

  api.group("webhooks", contract.webhooks, {
    list: async (ctx) => {
      const rows = await ctx.tx
        .select()
        .from(webhooks)
        .where(eq(webhooks.projectId, ctx.project.row.id))
        .orderBy(asc(webhooks.name));
      const items = [];
      for (const row of rows) items.push(await show(ctx, row));
      return { items };
    },
    create: async (ctx, { body: { settings, ...body } }) => {
      const id = Bun.randomUUIDv7();
      const type = webhookSettings[body.kind];
      const full = readSettingsOf(type, settings);
      await needNames(ctx, body);
      await check(ctx, body.kind, full);
      const { shown, hidden } = split(type, full);
      const signing = body.kind === "http" ? { key: newKey() } : undefined;
      const { id: projectId, orgId } = ctx.project.row;
      const [row] = await ctx.tx
        .insert(webhooks)
        .values({
          id,
          orgId,
          projectId,
          ...body,
          settings: shown,
          sealed: await seal(ctx, id, hidden, signing),
          position: await lastEvent(ctx.tx, projectId),
        })
        .returning()
        .catch(sameName);
      ctx.note({ target: body.name, ...body, settings: shown });
      return { ...(await show(ctx, row!)), signingKey: signing?.key ?? null };
    },
    update: async (ctx, { params, body: { settings, paused, ...body } }) => {
      const old = await webhookOf(ctx, params.webhook);
      const kind = old.kind as WebhookKind;
      const type = webhookSettings[kind];
      if (body.environments || body.path) await needNames(ctx, { ...old, ...body });
      let next = {};
      if (settings) {
        const { signing, ...now } = await openHidden(services, ctx.tx, ctx.org.id, old);
        const full = readSettingsOf(type, keepHidden(type, old.settings, now, settings));
        await check(ctx, kind, full);
        const { shown, hidden } = split(type, full);
        next = { settings: shown, sealed: await seal(ctx, old.id, hidden, signing as Signing) };
        ctx.note({ settings: shown });
      }
      const [row] = await ctx.tx
        .update(webhooks)
        .set({
          ...next,
          ...body,
          ...(paused !== undefined && { pausedAt: paused ? (old.pausedAt ?? new Date()) : null }),
          // Whoever changed something wants to see at once whether it helped.
          nextTryAt: null,
          failures: 0,
        })
        .where(eq(webhooks.id, old.id))
        .returning()
        .catch(sameName);
      ctx.note({ target: old.name, ...body, ...(paused !== undefined && { paused }) });
      if (!row!.pausedAt) await services.jobs.send(ctx.tx, "webhooks.deliver", { projectId: old.projectId });
      return show(ctx, row!);
    },
    test: async (ctx, { params }) => {
      // Not held: the try is written down outside of this transaction and points at the row.
      const row = await webhookOf(ctx, params.webhook, false);
      ctx.note({ target: row.name });
      await patient(ctx.tx);
      const event = {
        orgId: row.orgId,
        projectId: row.projectId,
        number: 0,
        at: new Date(),
        kind: "webhook.test",
        by: byActor(ctx.actor),
        data: { webhook: row.name },
      };
      await sendTo(services, row, showEvent(event, ctx.project.row)).catch(toRefusal);
      return done;
    },
    renewKey: async (ctx, { params }) => {
      const row = await webhookOf(ctx, params.webhook);
      ctx.note({ target: row.name });
      const { signing, ...hidden } = await openHidden(services, ctx.tx, ctx.org.id, row);
      if (!signing) throw new Refusal("invalid_request", "Only messages to an address of your own are signed.");
      const oldUntil = new Date(Date.now() + 86_400_000).toISOString();
      const next = { key: newKey(), old: (signing as Signing).key, oldUntil };
      await ctx.tx
        .update(webhooks)
        .set({ sealed: await seal(ctx, row.id, hidden, next) })
        .where(eq(webhooks.id, row.id));
      return { signingKey: next.key };
    },
    replay: async (ctx, { params, body }) => {
      const old = await webhookOf(ctx, params.webhook);
      const after = Number(body.after);
      ctx.note({ target: old.name, after });
      if (after > (await lastEvent(ctx.tx, old.projectId)))
        throw new Refusal("invalid_request", "There is no event with this number yet.");
      const position = Math.max(after, await forgotten(ctx.tx, old.projectId));
      const [row] = await ctx.tx
        .update(webhooks)
        .set({ position, nextTryAt: null, failures: 0, failingSince: null, lastError: null })
        .where(eq(webhooks.id, old.id))
        .returning();
      await services.jobs.send(ctx.tx, "webhooks.deliver", { projectId: old.projectId });
      return show(ctx, row!);
    },
    tries: async (ctx, { params }) => {
      const { id } = await webhookOf(ctx, params.webhook, false);
      const rows = await ctx.tx
        .select()
        .from(webhookTries)
        .where(eq(webhookTries.webhookId, id))
        .orderBy(desc(webhookTries.id))
        .limit(100);
      return { items: rows.map((row) => ({ ...row, event: String(row.event), at: row.at.toISOString() })) };
    },
    delete: async (ctx, { params }) => {
      const row = await webhookOf(ctx, params.webhook);
      await ctx.tx.delete(webhooks).where(eq(webhooks.id, row.id));
      ctx.note({ target: row.name });
      return done;
    },
  });

  const filterOf = (query: {
    kinds?: string[] | undefined;
    environment?: string | undefined;
    path?: string | undefined;
  }) => ({
    events: query.kinds ?? [],
    environments: query.environment ? [query.environment] : [],
    path: query.path ?? "/**",
  });
  api.group("events", contract.events, {
    list: async (ctx, { query }) => {
      const { row } = ctx.project;
      const filter = filterOf(query);
      const items = [];
      let at = Number(query.after ?? 0) || 0;
      let more = true;
      // Events that somebody may not see are skipped, so more are read until the page is full.
      while (more && items.length <= query.limit) {
        const rows = query.last
          ? await eventsBefore(ctx.tx, row.id, at || undefined, 200)
          : await eventsAfter(ctx.tx, row.id, at, 200);
        for (const one of rows) {
          const mine = visible(one, ctx.project, ctx.actor.principal.id);
          const event = mine && wanted(mine, filter);
          if (event) items.push(showEvent(event, row));
          if (items.length > query.limit) break;
        }
        at = rows.at(-1)?.number ?? at;
        more = rows.length === 200;
      }
      const page = items.slice(0, query.limit);
      return { items: page, next: items.length > query.limit ? page.at(-1)!.id : null };
    },
    stream: (ctx, { query }) =>
      streamEvents(ctx, live, filterOf(query), ctx.request.headers.get("last-event-id") ?? query.after),
  });
}
