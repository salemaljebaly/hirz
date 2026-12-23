import { type DynamicKind, dynamicFacts, dynamicKinds } from "@hirz/contracts";
import { connections, type dynamicSecrets, inOrganization, leases, type Queries, type Transaction } from "@hirz/db";
import { type Issuer, type Naming, newName, newPassword, ProviderError } from "@hirz/providers";
import { issuer } from "@hirz/providers/services";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { asSystem } from "../../core/as-system";
import type { Context, Services } from "../../core/context";
import { Refusal } from "../../core/errors";
import { openHidden } from "../../core/hidden";
import { notBlocked } from "../../core/server-people";
import { type ConnectionRow, reasonOf, serviceOf } from "../connections";
import { adminsOf, inform } from "../notices";

export type DynamicRow = typeof dynamicSecrets.$inferSelect;
export type LeaseRow = typeof leases.$inferSelect;
const place = (id: string) => ({ use: "lease", id });

async function issuerOf(
  services: Services,
  tx: Transaction,
  kind: DynamicKind,
  connection: ConnectionRow | undefined,
  settings: Record<string, unknown>,
): Promise<Issuer & { naming: Naming | undefined }> {
  const from = connection && (await serviceOf(services, tx, connection));
  return issuer(kind, from, dynamicKinds[kind].settings.parse(settings) as never);
}
const connectionOf = async (tx: Transaction, id: string | null) => {
  if (!id) return;
  const [row] = await tx.select().from(connections).where(eq(connections.id, id));
  return row;
};

type Source = Pick<DynamicRow, "id" | "connectionId" | "kind" | "name" | "path" | "longest"> & {
  environment: string;
  /** What everybody may see of the settings. */
  settings: Record<string, unknown>;
  hidden: Record<string, unknown>;
  /** Not stored yet, so a lease cannot point at it. */
  draft?: boolean;
};
/**
 * Makes one credential. The lease is stored before the other service is asked,
 * in a transaction of its own. When the server is killed, or an answer is
 * lost, the row is what remains, and the sweep takes away what it names.
 */
export async function issueLease(ctx: Context, from: Source, seconds: number) {
  const { services, actor, org } = ctx;
  const kind = from.kind as DynamicKind;
  const facts = dynamicFacts(kind, from.settings);
  const connection = await connectionOf(ctx.tx, from.connectionId);
  const makes = await issuerOf(services, ctx.tx, kind, connection, { ...from.settings, ...from.hidden });
  const now = Date.now();
  const lasts = Math.min(facts.longest ?? Number.POSITIVE_INFINITY, Math.max(facts.shortest ?? 0, seconds));
  const asked = new Date(now + lasts * 1000);
  const id = Bun.randomUUIDv7();
  const grant = { name: newName(makes.naming), password: newPassword(makes.naming?.password), until: asked };
  await inOrganization(services.app, org.id, (tx) =>
    tx.insert(leases).values({
      id,
      orgId: org.id,
      projectId: ctx.project.row.id,
      dynamicId: from.draft ? null : from.id,
      dynamicName: from.name,
      environment: from.environment,
      path: from.path,
      connectionId: from.connectionId,
      kind,
      settings: from.settings,
      name: grant.name,
      holderKind: actor.kind,
      holderName: actor.name,
      principalKind: actor.principal.kind,
      principalId: actor.principal.id,
      tokenId: actor.tokenId ?? null,
      busyUntil: sql`now() + interval '5 minutes'`,
      expiresAt: asked,
      latest: new Date(now + Math.max(from.longest, lasts) * 1000),
    }),
  );
  try {
    const { fields, handle, until } = await makes.issue(grant);
    const expiresAt = until ?? asked;
    const sealed = handle && (await services.keys.sealFor(ctx.tx, org.id, JSON.stringify(handle), place(id)));
    const [row] = await ctx.tx
      .update(leases)
      .set({
        state: "active",
        busyUntil: null,
        expiresAt,
        ...(sealed && { sealed }),
        ...(!facts.renews && { latest: expiresAt }),
      })
      .where(eq(leases.id, id))
      .returning();
    await services.jobs.send(ctx.tx, "leases.end", { id }, { startAfter: expiresAt });
    return { row: row!, fields };
  } catch (error) {
    // The answer may have been lost, or only half of it was made. Whatever is there goes away.
    await services.system
      .update(leases)
      .set({ state: "ending", busyUntil: null, nextTryAt: new Date(), problem: reasonOf(error).slice(0, 500) })
      .where(eq(leases.id, id));
    await services.jobs.send(services.system, "leases.end", { id });
    throw error;
  }
}

/** Moves the end, at the other side too where that knows about it. */
export async function moveEnd(services: Services, tx: Transaction, row: LeaseRow, until: Date) {
  const makes = await issuerOf(
    services,
    tx,
    row.kind as DynamicKind,
    await connectionOf(tx, row.connectionId),
    row.settings,
  );
  await makes.renew?.({ name: row.name, handle: await handleOf(services, tx, row) }, until);
}
const handleOf = async ({ keys }: Services, tx: Queries, { id, orgId, sealed }: LeaseRow) =>
  sealed ? JSON.parse((await keys.openFor(tx, orgId, sealed, place(id))).toString("utf8")) : undefined;

const endsItself = "It cannot be taken back. It ends by itself.";
type Next = Partial<typeof leases.$inferInsert>;
const over = (): Next => ({
  state: "ended",
  endedAt: new Date(),
  sealed: null,
  problem: null,
  busyUntil: null,
  nextTryAt: null,
});
/** Takes one credential away at the other side, and says what the row becomes. */
export async function takeAway(services: Services, tx: Transaction, row: LeaseRow): Promise<Next> {
  const kind = row.kind as DynamicKind;
  // Nobody else has to be asked for these.
  if (!row.connectionId) return row.expiresAt <= new Date() ? over() : waits(row);
  try {
    const connection = await connectionOf(tx, row.connectionId);
    const makes = await issuerOf(services, tx, kind, connection, row.settings);
    const gone = await makes.remove({ name: row.name, handle: await handleOf(services, tx, row) });
    return gone === false && row.expiresAt > new Date() ? waits(row) : over();
  } catch (error) {
    if (!(error instanceof ProviderError || error instanceof Refusal))
      services.log.error("A lease could not be ended", { lease: row.id, error });
    const failures = row.failures + 1;
    return {
      state: "ending",
      failures,
      busyUntil: null,
      problem: reasonOf(error).slice(0, 500),
      nextTryAt: new Date(Date.now() + Math.min(3600, 30 * 2 ** Math.min(failures, 7)) * 1000),
    };
  }
}
const waits = (row: LeaseRow): Next => ({
  state: "active",
  busyUntil: null,
  problem: endsItself,
  nextTryAt: row.expiresAt,
});

/**
 * Why a lease ends before its time: what it came from is gone, or whoever it
 * was made for may not be here any more.
 */
const orphan = sql`(
  ${leases.dynamicId} is null
  or exists (select from organizations o where o.id = ${leases.orgId} and o.state = 'closed')
  or exists (select from projects p where p.id = ${leases.projectId} and p.deleted_at is not null)
  or case ${leases.principalKind}
    when 'user' then not exists (select from members m where m.org_id = ${leases.orgId}
      and m.user_id = ${leases.principalId} and m.suspended_at is null and ${notBlocked(sql`m.user_id`)})
    else not exists (select from machines m where m.id::text = ${leases.principalId} and m.disabled_at is null)
  end
  or (${leases.tokenId} is not null and not exists (
    with recursive line as (
      select t.id, t.parent_id, t.revoked_at from tokens t where t.id = ${leases.tokenId}
      union all select t.id, t.parent_id, t.revoked_at from tokens t join line on t.id = line.parent_id
    ) select from line having count(*) > 0 and bool_and(revoked_at is null)
  ))
)`;
const free = or(isNull(leases.busyUntil), lt(leases.busyUntil, sql`now()`));
const rested = or(isNull(leases.nextTryAt), sql`${leases.nextTryAt} <= now()`);
const hasToEnd = and(
  free,
  rested,
  or(
    sql`${leases.state} in ('issuing', 'ending')`,
    and(eq(leases.state, "active"), or(sql`${leases.expiresAt} <= now()`, orphan)),
  ),
);

/** One lease, if its time has come. Doing it twice does no harm. */
export async function endLease(services: Services, { id }: { id: string }) {
  const { system } = services;
  const [row] = await system
    .update(leases)
    .set({ state: "ending", busyUntil: sql`now() + interval '5 minutes'` })
    .where(and(eq(leases.id, id), hasToEnd))
    .returning();
  if (!row) return;
  // Not as part of the project: it may have been deleted, which is one reason to be here.
  const next = await inOrganization(services.app, row.orgId, async (tx) => {
    await tx.execute(sql`set local idle_in_transaction_session_timeout = '4min'`);
    return takeAway(services, tx, row);
  });
  const [now] = await system.update(leases).set(next).where(eq(leases.id, id)).returning();
  if (now) await told(services, now);
}
const patience = 3;
/** What was made and when it ended is in the audit log. That it cannot be ended is something people have to know. */
async function told(services: Services, row: LeaseRow) {
  const stuck = row.state === "ending" && row.failures >= patience && !row.reportedAt;
  if (row.state !== "ended" && !stuck) return;
  const where = { orgId: row.orgId, projectId: row.projectId };
  const who = { id: row.id, name: `Lease: ${row.dynamicName}`, action: stuck ? "dynamic.stuck" : "dynamic.ended" };
  await asSystem(services, where, who, async (ctx) => {
    const { dynamicName: name, environment, path, problem } = row;
    ctx.note({ target: name, credential: row.name, holder: row.holderName, ...(problem && { problem }) });
    if (!stuck) return;
    await ctx.tx.update(leases).set({ reportedAt: new Date() }).where(eq(leases.id, row.id));
    ctx.emit("lease.stuck", { id: row.id, dynamic: name, name: row.name, environment, path, problem: problem ?? "" });
    const { name: project, slug } = ctx.project.row;
    await inform({ tx: ctx.tx, jobs: services.jobs }, where, await adminsOf(ctx.tx, row.projectId), {
      kind: "lease-stuck",
      about: row.id,
      data: {
        name,
        project,
        place: `${project}, ${environment}${path === "/" ? "" : path}`,
        reason: `${row.name}: ${problem}`,
      },
      page: `/projects/${slug}/dynamic`,
    });
  });
}
/** Every minute: leases whose job was lost, whose maker was killed, and whose holder was cut off. */
export async function sweepLeases(services: Services) {
  const rows = await services.system.select({ id: leases.id }).from(leases).where(hasToEnd).limit(1000);
  for (const { id } of rows) await services.jobs.send(services.system, "leases.end", { id });
}

export const hiddenOf = (services: Services, tx: Transaction, row: DynamicRow) =>
  openHidden(services, tx, row.orgId, row);
