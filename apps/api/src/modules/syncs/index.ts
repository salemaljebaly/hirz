import { type AnswerInput, type ConnectionKind, contract, type SyncKind, showsOf } from "@hirz/contracts";
import { sha256 } from "@hirz/crypto";
import { connections, environments, isDuplicate, outer, syncItems, syncRuns, syncs } from "@hirz/db";
import { syncChoices } from "@hirz/providers/services";
import { asc, desc, eq, sql } from "drizzle-orm";
import { refuse } from "../../core/access";
import type { Context } from "../../core/context";
import { done, notFound, Refusal } from "../../core/errors";
import { readSettingsOf } from "../../core/hidden";
import type { Api } from "../../core/server";
import { connectionFor, patient, serviceOf, toRefusal } from "../connections";
import { change } from "../secrets/change";
import { environmentOf, needFolder } from "../secrets/places";
import { secretsIn } from "../secrets/read";
import { environmentFor, factsOf, openPlace, planFor, type SyncRow } from "./engine";

/** Two syncs with the same place write to the same names, whatever connection they use. A switch is how, not where. */
const placeKey = (kind: string, target: object, account: string | null) => {
  const where = Object.entries(target).filter(([, value]) => typeof value !== "boolean");
  return sha256(JSON.stringify([kind, where.sort(([a], [b]) => (a < b ? -1 : 1)), account]));
};

export function syncsModule(api: Api) {
  const { services } = api;
  const fields = {
    row: syncs,
    environment: environments.slug,
    connection: { id: connections.id, name: connections.name },
    items: sql<number>`(select count(*)::int from ${syncItems} i where i.sync_id = ${outer(syncs.id)})`,
  };
  type Found = { row: SyncRow; environment: string; connection: { id: string; name: string }; items: number };
  const find = (ctx: Context, id?: string): Promise<Found[]> =>
    ctx.tx
      .select(fields)
      .from(syncs)
      .innerJoin(environments, eq(environments.id, syncs.environmentId))
      .innerJoin(connections, eq(connections.id, syncs.connectionId))
      .where(
        sql`${syncs.projectId} = ${ctx.project.row.id}${id === undefined ? sql`` : sql` and ${syncs.id}::text = ${id}`}`,
      )
      .orderBy(asc(syncs.name));
  const show = ({ row, environment, connection, items }: Found): AnswerInput<typeof contract.syncs.get> => ({
    id: row.id,
    name: row.name,
    kind: row.kind as SyncKind,
    connection,
    environment,
    path: row.path,
    target: row.target,
    options: row.options,
    state: row.state,
    problem: row.problem,
    keys: row.keys,
    paused: !!row.pausedAt,
    removing: row.removing,
    items,
    shows: showsOf(factsOf(row.kind), row.target),
    checkedAt: row.checkedAt?.toISOString() ?? null,
    syncedAt: row.syncedAt?.toISOString() ?? null,
    nextTryAt: row.nextTryAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  });
  const one = async (ctx: Context, id: string, action: "syncs.read" | "syncs.manage"): Promise<Found> => {
    const [found] = await find(ctx, id);
    if (!found) throw notFound("The sync");
    const place = { environment: found.environment, path: found.row.path };
    if (!ctx.project.can(action, place)) refuse(action, place);
    return found;
  };
  const needConnection = async (ctx: Context, id: string, kind: string) => {
    const connection = await connectionFor(ctx, id);
    const { title, connection: fitting } = factsOf(kind);
    if (!fitting.includes(connection.kind as ConnectionKind))
      throw new Refusal("invalid_request", `A sync to ${title} needs another kind of connection.`, {
        problems: [{ field: "body.connection", problem: `Choose one of: ${fitting.join(", ")}.` }],
      });
    return connection;
  };
  /** Owning a place where unrelated things live would delete them all. */
  const needNarrow = (row: Pick<SyncRow, "kind" | "options" | "target">) => {
    const { options, target } = row;
    if (options.deletes === "all" && !options.prefix && !options.suffix && factsOf(row.kind).wide?.(target))
      throw new Refusal(
        "invalid_request",
        "This place also holds what has nothing to do with this sync. Choose a prefix, or delete only what the sync made.",
        { problems: [{ field: "body.deletes", problem: "Needs a prefix." }] },
      );
  };
  const sameName = (error: unknown): never => {
    if (isDuplicate(error)) throw new Refusal("already_exists", "There is a sync with this name in the project.");
    throw error;
  };

  api.group("syncs", contract.syncs, {
    list: async (ctx) => ({
      items: (await find(ctx))
        .filter(({ row, environment }) => ctx.project.can("syncs.read", { environment, path: row.path }))
        .map(show),
    }),
    get: async (ctx, { params }) => show(await one(ctx, params.sync, "syncs.read")),
    create: async (ctx, { body }) => {
      const { name, kind, connection: connectionId, environment: slug, path, target: given, ...options } = body;
      const environment = await environmentOf(ctx, slug);
      const place = { environment: slug, path };
      ctx.project.need("syncs.manage", place);
      // A sync carries values out, so only who may read them may make one.
      ctx.project.need("secrets.read", place);
      await needFolder(ctx.tx, environment.id, path);
      const connection = await needConnection(ctx, connectionId, kind);
      const target = readSettingsOf(factsOf(kind).target, given);
      needNarrow({ kind, options, target });
      const id = Bun.randomUUIDv7();
      await ctx.tx
        .insert(syncs)
        .values({
          id,
          orgId: ctx.org.id,
          projectId: ctx.project.row.id,
          environmentId: environment.id,
          path,
          connectionId: connection.id,
          kind,
          name,
          target,
          place: placeKey(kind, target, connection.account),
          options,
        })
        .catch(sameName);
      ctx.note({ target: name, kind, environment: slug, path, to: target, connection: connection.name });
      return show((await find(ctx, id))[0]!);
    },
    update: async (ctx, { params, body }) => {
      const { row: old, environment } = await one(ctx, params.sync, "syncs.manage");
      const { name, connection: connectionId, target: given, paused, ...rest } = body;
      ctx.project.need("secrets.read", { environment, path: old.path });
      const changed = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined));
      const options = { ...old.options, ...changed };
      const connection = await needConnection(ctx, connectionId ?? old.connectionId, old.kind);
      const target = given ? readSettingsOf(factsOf(old.kind).target, given) : old.target;
      needNarrow({ kind: old.kind, options, target });
      const place = placeKey(old.kind, target, connection.account);
      const moved = place !== old.place;
      const other =
        moved ||
        (["prefix", "suffix"] as const).some((key) => options[key] !== old.options[key]) ||
        (options.deletes === "all" && old.options.deletes !== "all");
      // What was written to the old place stays there. It is no longer this sync's business.
      if (moved) await ctx.tx.delete(syncItems).where(eq(syncItems.syncId, old.id));
      const now = new Date();
      await ctx.tx
        .update(syncs)
        .set({
          options,
          target,
          place,
          connectionId: connection.id,
          ...(name && { name }),
          ...(paused !== undefined && { pausedAt: paused ? (old.pausedAt ?? now) : null }),
          ...(other
            ? { state: "new" as const, plan: null, problem: null, keys: [], nextTryAt: null, dirtyAt: null }
            : old.state !== "new" && { nextTryAt: now }),
        })
        .where(eq(syncs.id, old.id))
        .catch(sameName);
      ctx.note({ target: old.name, ...changed, ...(name && { name }), ...(paused !== undefined && { paused }) });
      if (moved) ctx.note({ to: target, connection: connection.name });
      if (!other && !paused && old.state !== "new") await services.jobs.send(ctx.tx, "syncs.run", { id: old.id });
      return show((await find(ctx, old.id))[0]!);
    },
    plan: async (ctx, { params }) => {
      const { row } = await one(ctx, params.sync, "syncs.manage");
      ctx.note({ target: row.name });
      await patient(ctx.tx);
      const { reads: _, ...plan } = await planFor(ctx, row).catch(toRefusal);
      return plan;
    },
    start: async (ctx, { params, body }) => {
      const { row } = await one(ctx, params.sync, "syncs.manage");
      if (row.removing) throw new Refusal("conflict", "This sync is being removed.");
      await patient(ctx.tx);
      const { reads, ...plan } = await planFor(ctx, row).catch(toRefusal);
      if (plan.id !== body.plan)
        throw new Refusal("conflict", "Something changed since you looked at the plan. Look at it again.", { plan });
      const set = { plan: plan.id, reads, problem: null, keys: [], failures: 0, nextTryAt: null, pausedAt: null };
      await ctx.tx
        .update(syncs)
        .set({ ...set, state: "waiting", busyUntil: null })
        .where(eq(syncs.id, row.id));
      await services.jobs.send(ctx.tx, "syncs.run", { id: row.id, check: true });
      const { create, update, delete: remove } = plan.counts;
      ctx.note({ target: row.name, create, update, delete: remove });
      return show((await find(ctx, row.id))[0]!);
    },
    run: async (ctx, { params, body }) => {
      const { row } = await one(ctx, params.sync, "syncs.manage");
      if (row.state === "new" || row.state === "asks")
        throw new Refusal("conflict", "Look at the plan of this sync and accept it first.");
      if (row.pausedAt) throw new Refusal("conflict", "This sync is paused.");
      await ctx.tx
        .update(syncs)
        .set({ dirtyAt: new Date(), everything: body.everything || row.everything, nextTryAt: null })
        .where(eq(syncs.id, row.id));
      await services.jobs.send(ctx.tx, "syncs.run", { id: row.id, check: true });
      ctx.note({ target: row.name, ...(body.everything && { everything: true }) });
      return show((await find(ctx, row.id))[0]!);
    },
    runs: async (ctx, { params }) => {
      const { row } = await one(ctx, params.sync, "syncs.read");
      const rows = await ctx.tx.select().from(syncRuns).where(eq(syncRuns.syncId, row.id)).orderBy(desc(syncRuns.id));
      return { items: rows.map(({ orgId: _, syncId: __, at, ...run }) => ({ ...run, at: at.toISOString() })) };
    },
    bring: async (ctx, { params, body }) => {
      const { row, environment: slug } = await one(ctx, params.sync, "syncs.manage");
      const facts = factsOf(row.kind);
      if (showsOf(facts, row.target) !== "values")
        throw new Refusal("invalid_request", `${facts.title} does not show values, so they cannot be copied here.`);
      const environment = await environmentFor(ctx.tx, row);
      const place = { environment: slug, path: row.path };
      const have = new Map((await secretsIn(ctx, environment, row.path)).map((secret) => [secret.name, secret]));
      await patient(ctx.tx);
      const { prefix, suffix } = row.options;
      const there = await openPlace(services, ctx.tx, row)
        .then((from) => from.read({ has: (key: string) => key.startsWith(prefix) } as unknown as ReadonlySet<string>))
        .catch(toRefusal);
      const [written, skipped]: [string[], string[]] = [[], []];
      const wishes = there.flatMap(({ key, value, fixed }) => {
        if (value === undefined || fixed || !key.startsWith(prefix) || !key.endsWith(suffix)) return [];
        const name = key.slice(prefix.length, key.length - suffix.length);
        const known = /^[^\s/=:]{1,512}$/.test(name) && ctx.project.can("secrets.write", { ...place, name });
        if (!known || (have.has(name) && !body.replace)) {
          skipped.push(name || key);
          return [];
        }
        written.push(name);
        return [{ kind: "write" as const, path: row.path, name, ownerId: null, value }];
      });
      const { requestId } = wishes.length
        ? await change(ctx, environment, wishes, `Copied from ${facts.title}`)
        : { requestId: null };
      ctx.note({ target: row.name, written, skipped });
      return { written, skipped, requestId };
    },
    delete: async (ctx, { params, query }) => {
      const { row } = await one(ctx, params.sync, "syncs.manage");
      ctx.note({ target: row.name, removed: query.remove });
      if (!query.remove || row.state === "new") {
        await ctx.tx.delete(syncs).where(eq(syncs.id, row.id));
        return done;
      }
      const set = { removing: true, plan: null, state: "waiting" as const, pausedAt: null, nextTryAt: null };
      await ctx.tx.update(syncs).set(set).where(eq(syncs.id, row.id));
      await services.jobs.send(ctx.tx, "syncs.run", { id: row.id, check: true });
      return done;
    },
    choices: async (ctx, { params, body }) => {
      const connection = await needConnection(ctx, params.connection, body.kind);
      await patient(ctx.tx);
      const items = await serviceOf(services, ctx.tx, connection)
        .then((client) => syncChoices(body.kind, client, body.field, body.target))
        .catch(toRefusal);
      return { items };
    },
  });
}
