import { type AnswerInput, type ConnectionKind, connectionSettings, contract } from "@hirz/contracts";
import { connections, inOrganization, isDuplicate, projects, syncs, type Transaction } from "@hirz/db";
import { ProviderError, type Service, service } from "@hirz/providers";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Context, Services } from "../core/context";
import { done, notFound, Refusal } from "../core/errors";
import { keepHidden, openHidden, readSettingsOf, sealHidden, split } from "../core/hidden";
import type { Api } from "../core/server";
import { connectionKeepers, inform } from "./notices";

export type ConnectionRow = typeof connections.$inferSelect;

/** Everything that goes to another service while a request waits gets this long. */
export const patient = (tx: Transaction) => tx.execute(sql`set local idle_in_transaction_session_timeout = '3min'`);

export async function serviceOf(services: Services, tx: Transaction, row: ConnectionRow): Promise<Service> {
  const kind = row.kind as ConnectionKind;
  const hidden = await openHidden(services, tx, row.orgId, row);
  return service(kind, connectionSettings[kind].parse({ ...row.settings, ...hidden }) as never, services.send);
}
/** What went wrong at the other service, in words that are safe to show. */
export const reasonOf = (error: unknown) =>
  error instanceof ProviderError || error instanceof Refusal ? error.message : "It failed on our side.";
export function toRefusal(error: unknown): never {
  if (!(error instanceof ProviderError)) throw error;
  const code = error.limited ? "too_many_requests" : error.unknown ? "provider_unknown" : "provider_failed";
  throw new Refusal(code, error.message, { reason: error.code, status: error.status });
}

/** A connection that this project may use. One that it may not is not there for it. */
export async function connectionFor(ctx: Context, id: string): Promise<ConnectionRow> {
  const [row] = await ctx.tx.select().from(connections).where(sql`${connections.id}::text = ${id}`);
  if (!row || (row.projects && !row.projects.includes(ctx.project.row.id))) throw notFound("The connection");
  return row;
}

/** How it went, in the fields of its row. */
const outcomeOf = (services: Services, tx: Transaction, row: ConnectionRow) =>
  serviceOf(services, tx, row)
    .then((client) => client.check())
    .then(
      (account) => ({ account, checkedAt: new Date(), failingSince: null, lastError: null }),
      (error) => ({
        checkedAt: new Date(),
        // That the service is down for a moment says nothing about the credential.
        failingSince: row.failingSince ?? (error instanceof ProviderError && error.mayPass ? null : new Date()),
        lastError: reasonOf(error).slice(0, 300),
      }),
    );

/**
 * Looks whether stored credentials still work, before somebody needs them.
 * When one does not, those who manage connections hear about it once. When it
 * works again, the syncs that waited for it go on.
 */
export async function checkConnections(services: Services, { id }: { id?: string }) {
  const { system, jobs } = services;
  const rows = await system
    .select()
    .from(connections)
    .where(
      id ? eq(connections.id, id) : sql`coalesce(${connections.checkedAt}, '-infinity') < now() - interval '1 day'`,
    )
    .limit(200);
  for (const row of rows)
    await inOrganization(services.app, row.orgId, async (tx) => {
      await patient(tx);
      const next = await outcomeOf(services, tx, row);
      const [now] = await tx
        .update(connections)
        .set(next)
        // Somebody may have typed a new password meanwhile. Then this answer is about the old one.
        .where(and(eq(connections.id, row.id), row.sealed ? eq(connections.sealed, row.sealed) : undefined))
        .returning();
      if (!now) return;
      if (row.failingSince && !now.failingSince)
        await tx.update(syncs).set({ nextTryAt: new Date() }).where(eq(syncs.connectionId, row.id));
      if (now.failingSince && !row.failingSince)
        await inform({ tx, jobs }, { orgId: row.orgId, projectId: null }, await connectionKeepers(tx, row.orgId), {
          kind: "connection-failing",
          about: `${row.id}/${now.failingSince.toISOString()}`,
          data: { name: row.name, place: row.name, reason: now.lastError ?? "" },
          page: "/settings/connections",
        });
    }).catch((error) => services.log.error("A connection could not be checked", { connection: row.id, error }));
}

export function connectionsModule(api: Api) {
  const { services } = api;
  const uses = (tx: Transaction, id: string) => tx.$count(syncs, eq(syncs.connectionId, id));
  const show = async (ctx: Context, row: ConnectionRow): Promise<AnswerInput<typeof contract.connections.create>> => ({
    id: row.id,
    kind: row.kind as ConnectionKind,
    name: row.name,
    settings: row.settings,
    hasSecret: !!row.sealed,
    projects: row.projects,
    account: row.account,
    checkedAt: row.checkedAt?.toISOString() ?? null,
    failingSince: row.failingSince?.toISOString() ?? null,
    lastError: row.lastError,
    uses: await uses(ctx.tx, row.id),
    createdAt: row.createdAt.toISOString(),
  });
  const rowOf = async (ctx: Context, id: string) => {
    const [row] = await ctx.tx.select().from(connections).where(sql`${connections.id}::text = ${id}`).for("update");
    if (!row) throw notFound("The connection");
    return row;
  };
  const needProjects = async (ctx: Context, ids: string[] | null | undefined) => {
    if (!ids?.length) return;
    const found = await ctx.tx.select({ id: projects.id }).from(projects).where(inArray(projects.id, ids));
    if (found.length !== new Set(ids).size) throw notFound("One of the projects");
  };
  const tryOut = (kind: ConnectionKind, settings: unknown) =>
    service(kind, settings as never, services.send)
      .check()
      .catch(toRefusal);
  const sameName = (error: unknown): never => {
    if (isDuplicate(error)) throw new Refusal("already_exists", "There is a connection with this name.");
    throw error;
  };
  const worked = { checkedAt: new Date(), failingSince: null, lastError: null };

  api.group("connections", contract.connections, {
    list: async (ctx) => {
      const items = [];
      for (const row of await ctx.tx.select().from(connections).orderBy(asc(connections.name)))
        items.push(await show(ctx, row));
      return { items };
    },
    create: async (ctx, { body }) => {
      await needProjects(ctx, body.projects);
      const id = Bun.randomUUIDv7();
      const type = connectionSettings[body.kind];
      const settings = readSettingsOf(type, body.settings);
      await patient(ctx.tx);
      const account = await tryOut(body.kind, settings);
      const { shown, hidden } = split(type, settings);
      const sealed = await sealHidden(services, ctx.tx, ctx.org.id, id, hidden);
      const [row] = await ctx.tx
        .insert(connections)
        .values({
          id,
          orgId: ctx.org.id,
          kind: body.kind,
          name: body.name,
          settings: shown,
          sealed,
          projects: body.projects,
          account,
          ...worked,
          checkedAt: new Date(),
        })
        .returning()
        .catch(sameName);
      ctx.note({ target: body.name, kind: body.kind, account, settings: shown });
      return show(ctx, row!);
    },
    update: async (ctx, { params, body: { name, settings, projects } }) => {
      const old = await rowOf(ctx, params.connection);
      await needProjects(ctx, projects);
      const kind = old.kind as ConnectionKind;
      const type = connectionSettings[kind];
      let next = {};
      if (settings) {
        const now = await openHidden(services, ctx.tx, ctx.org.id, old);
        const full = readSettingsOf(type, keepHidden(type, old.settings, now, settings));
        await patient(ctx.tx);
        const account = await tryOut(kind, full);
        const { shown, hidden } = split(type, full);
        const sealed = await sealHidden(services, ctx.tx, ctx.org.id, old.id, hidden);
        next = { settings: shown, sealed, account, ...worked, checkedAt: new Date() };
        // Whoever fixed a credential wants to see the rest go on.
        await ctx.tx.update(syncs).set({ nextTryAt: new Date() }).where(eq(syncs.connectionId, old.id));
      }
      if (projects) {
        const [other] = await ctx.tx
          .select({ name: syncs.name, project: syncs.projectId })
          .from(syncs)
          .where(eq(syncs.connectionId, old.id))
          .then((rows) => rows.filter((row) => !projects.includes(row.project)));
        if (other) throw new Refusal("in_use", `The sync "${other.name}" of another project uses it.`);
      }
      const [row] = await ctx.tx
        .update(connections)
        .set({ ...next, ...(name && { name }), ...(projects !== undefined && { projects }), orgId: ctx.org.id })
        .where(eq(connections.id, old.id))
        .returning()
        .catch(sameName);
      ctx.note({ target: old.name, ...(name && { name }), ...(projects !== undefined && { projects }) });
      if (settings) ctx.note({ settings: row!.settings, account: row!.account });
      return show(ctx, row!);
    },
    check: async (ctx, { params }) => {
      const old = await rowOf(ctx, params.connection);
      ctx.note({ target: old.name });
      await patient(ctx.tx);
      const result = await outcomeOf(services, ctx.tx, old);
      const [row] = await ctx.tx.update(connections).set(result).where(eq(connections.id, old.id)).returning();
      return show(ctx, row!);
    },
    delete: async (ctx, { params }) => {
      const row = await rowOf(ctx, params.connection);
      const count = await uses(ctx.tx, row.id);
      if (count) throw new Refusal("in_use", `${count} syncs still use this connection.`, { uses: count });
      await ctx.tx.delete(connections).where(eq(connections.id, row.id));
      ctx.note({ target: row.name });
      return done;
    },
    usable: async (ctx) => {
      const rows = await ctx.tx.select().from(connections).orderBy(asc(connections.name));
      return {
        items: rows
          .filter((row) => !row.projects || row.projects.includes(ctx.project.row.id))
          .map((row) => ({
            id: row.id,
            kind: row.kind as ConnectionKind,
            name: row.name,
            account: row.account,
            failingSince: row.failingSince?.toISOString() ?? null,
          })),
      };
    },
  });
}
