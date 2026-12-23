import { type AnswerInput, type ConnectionKind, connectionSettings, contract } from "@hirz/contracts";
import {
  accountSearches,
  certificateAuthorities,
  certificateDeliveries,
  certificateSearches,
  certificateVersions,
  connections,
  decoys,
  dynamicSecrets,
  gateways,
  inOrganization,
  isDuplicate,
  leases,
  projects,
  type Queries,
  repositories,
  rotations,
  syncs,
  type Transaction,
} from "@hirz/db";
import { ProviderError, type Service } from "@hirz/providers";
import { service } from "@hirz/providers/services";
import { and, asc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { Context, Services } from "../core/context";
import { done, notFound, Refusal } from "../core/errors";
import { keepHidden, needTyped, openHidden, readSettingsOf, sealHidden, split } from "../core/hidden";
import type { Api } from "../core/server";
import { type Way, wayOf } from "../core/way";
import { connectionKeepers, inform } from "./notices";

export type ConnectionRow = typeof connections.$inferSelect;

/** Everything that goes to another service while a request waits gets this long. */
export const patient = (tx: Transaction) => tx.execute(sql`set local idle_in_transaction_session_timeout = '3min'`);

export async function serviceOf(services: Services, tx: Queries, row: ConnectionRow): Promise<Service> {
  const kind = row.kind as ConnectionKind;
  const hidden = await openHidden(services, tx, row.orgId, row);
  const settings = connectionSettings[kind].parse({ ...row.settings, ...hidden });
  const { send, reach } = await wayOf(services, row);
  return service(kind, settings as never, send, reach);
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

/** The authorities of others that are asked over it, or whose records it writes. */
const asked = (id: string) =>
  or(eq(certificateAuthorities.connectionId, id), eq(certificateAuthorities.dnsConnectionId, id));
/** What waited because the credential was wrong is tried again now. */
async function goOn(tx: Transaction, id: string) {
  await tx
    .update(certificateVersions)
    .set({ tryAt: new Date() })
    .where(
      and(
        isNotNull(certificateVersions.tryAt),
        inArray(
          certificateVersions.authorityId,
          tx.select({ id: certificateAuthorities.id }).from(certificateAuthorities).where(asked(id)),
        ),
      ),
    );
  const set = { nextTryAt: new Date() };
  await tx.update(certificateDeliveries).set(set).where(eq(certificateDeliveries.connectionId, id));
  await tx.update(syncs).set(set).where(eq(syncs.connectionId, id));
  await tx
    .update(leases)
    .set(set)
    .where(and(eq(leases.connectionId, id), eq(leases.state, "ending")));
  await tx
    .update(rotations)
    .set(set)
    .where(and(eq(rotations.connectionId, id), eq(rotations.state, "failing")));
}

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
      if (row.failingSince && !now.failingSince) await goOn(tx, row.id);
      if (now.failingSince && !row.failingSince)
        await inform({ tx, jobs }, { orgId: row.orgId, projectId: null }, await connectionKeepers(tx, row.orgId), {
          kind: "connection-failing",
          about: `${row.id}/${now.failingSince.toISOString()}`,
          data: { name: row.name, place: row.name, reason: now.lastError ?? "" },
          page: "/connections",
        });
    }).catch((error) => services.log.error("A connection could not be checked", { connection: row.id, error }));
}

export function connectionsModule(api: Api) {
  const { services } = api;
  /** Everything that would stop working without it. */
  const uses = async (tx: Transaction, id: string) => {
    const { rows } = await tx.execute<{ count: number }>(sql`select (
      (select count(*) from ${syncs} where connection_id = ${id}) + (select count(*) from ${rotations} where connection_id = ${id})
      + (select count(*) from ${certificateSearches} where connection_id = ${id})
      + (select count(*) from ${certificateDeliveries} where connection_id = ${id})
      + (select count(*) from ${repositories} where connection_id = ${id})
      + (select count(*) from ${accountSearches} where connection_id = ${id})
      + (select count(*) from ${certificateAuthorities} where connection_id = ${id} or dns_connection_id = ${id})
      + (select count(*) from ${dynamicSecrets} where connection_id = ${id}) + (select count(*) from ${decoys} where connection_id = ${id})
      + (select count(*) from ${leases} where connection_id = ${id} and state in ('issuing', 'active', 'ending')))::int as count`);
    return rows[0]!.count;
  };
  const gatewayName = async (tx: Transaction, id: string | null) => {
    if (!id) return null;
    const [row] = await tx.select({ id: gateways.id, name: gateways.name }).from(gateways).where(eq(gateways.id, id));
    return row ?? null;
  };
  const show = async (ctx: Context, row: ConnectionRow): Promise<AnswerInput<typeof contract.connections.create>> => ({
    id: row.id,
    kind: row.kind as ConnectionKind,
    name: row.name,
    settings: row.settings,
    hasSecret: !!row.sealed,
    projects: row.projects,
    gateway: await gatewayName(ctx.tx, row.gatewayId),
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
  /** Whether it works, who we are there, and what it told about itself. */
  const tryOut = async (kind: ConnectionKind, settings: Record<string, unknown>, way: Way) => {
    const { send, reach } = await wayOf(services, way);
    const client = service(kind, settings as never, send, reach);
    const account = await client.check().catch(toRefusal);
    return { account, full: { ...settings, ...client.learned?.() } };
  };
  const needGateway = async (ctx: Context, id: string | null | undefined) => {
    if (!id) return id ?? null;
    const [row] = await ctx.tx.select().from(gateways).where(sql`${gateways.id}::text = ${id}`);
    if (!row) throw notFound("The gateway");
    return row.id;
  };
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
      const gatewayId = await needGateway(ctx, body.gateway);
      const { account, full } = await tryOut(body.kind, settings, { orgId: ctx.org.id, gatewayId });
      const { shown, hidden } = split(type, full);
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
          gatewayId,
          account,
          ...worked,
          checkedAt: new Date(),
        })
        .returning()
        .catch(sameName);
      ctx.note({ target: body.name, kind: body.kind, account, settings: shown });
      return show(ctx, row!);
    },
    update: async (ctx, { params, body: { name, settings, projects, gateway } }) => {
      const old = await rowOf(ctx, params.connection);
      await needProjects(ctx, projects);
      const kind = old.kind as ConnectionKind;
      const type = connectionSettings[kind];
      let next = {};
      const gatewayId = gateway === undefined ? old.gatewayId : await needGateway(ctx, gateway);
      if (settings || gatewayId !== old.gatewayId) {
        const now = await openHidden(services, ctx.tx, ctx.org.id, old);
        if (gatewayId !== old.gatewayId)
          needTyped(now, settings ?? {}, "Another gateway leads to another place, so type the password again.");
        const wanted = settings ? keepHidden(type, old.settings, now, settings) : { ...old.settings, ...now };
        await patient(ctx.tx);
        const { account, full } = await tryOut(kind, readSettingsOf(type, wanted), { orgId: ctx.org.id, gatewayId });
        const { shown, hidden } = split(type, full);
        const sealed = await sealHidden(services, ctx.tx, ctx.org.id, old.id, hidden);
        next = { settings: shown, sealed, account, gatewayId, ...worked, checkedAt: new Date() };
        // Whoever fixed a credential wants to see the rest go on.
        await goOn(ctx.tx, old.id);
      }
      if (projects) {
        const used = [syncs, rotations, dynamicSecrets, decoys, certificateSearches, certificateAuthorities];
        for (const table of [...used, certificateDeliveries, repositories, accountSearches]) {
          const rows = await ctx.tx
            .select({ name: "name" in table ? table.name : table.kind, project: table.projectId })
            .from(table)
            .where(table === certificateAuthorities ? asked(old.id) : eq(table.connectionId, old.id));
          const other = rows.find((row) => !projects.includes(row.project));
          if (other) throw new Refusal("in_use", `"${other.name}" of another project uses it.`);
        }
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
      if (count) throw new Refusal("in_use", `${count} things still use this connection.`, { uses: count });
      // Leases that are over still name it.
      await ctx.tx.update(leases).set({ connectionId: null }).where(eq(leases.connectionId, row.id));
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
