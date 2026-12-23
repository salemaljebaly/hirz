import type { AccountSessionEnd } from "@hirz/contracts";
import { accountSessionParts, accountSessions, leases, logins, rotations } from "@hirz/db";
import { and, eq, inArray, isNotNull, lte, type SQL, sql } from "drizzle-orm";
import { asSystem } from "../../core/as-system";
import type { Context, Services } from "../../core/context";
import { endHeld, openHeld } from "../dynamic/held";
import { adminsOf, inform } from "../notices";
import { changersOf, heldPlace, onlySecret, rulesOf, type SessionRow } from "./open";
import { visitsOf } from "./visits";

export const aboutSession = (row: SessionRow) => ({
  ...{ id: row.id, name: row.accountName, kind: row.kind, environment: row.environment, path: row.path },
});

/** Sessions of whoever does nothing, and those whose time is over. */
export const overdue = sql`(${accountSessions.endsAt} <= now()
  or ${accountSessions.usedAt} + (${accountSessions.rules}->>'idle')::int * interval '1 minute' <= now())`;
export const whyOverdue = (row: SessionRow): AccountSessionEnd => (row.endsAt <= new Date() ? "time" : "idle");

/**
 * Ends sessions with everything that hangs on them: who is connected is cut
 * off, credentials that were made for them end, and one that somebody has seen
 * is changed.
 */
export async function endSessions(ctx: Context, which: SQL | undefined, why: AccountSessionEnd, by: string | null) {
  const { tx, services, project } = ctx;
  const rows = await tx
    .update(accountSessions)
    .set({
      ...{ state: "ended" as const, endedWhy: why, endedBy: by, endedAt: sql`now()` },
      keepUntil: sql`now() + (${accountSessions.rules}->>'keepDays')::int * interval '1 day'`,
    })
    .where(and(eq(accountSessions.projectId, project.row.id), eq(accountSessions.state, "active"), which))
    .returning();
  for (const row of rows) {
    await letGo(ctx, row);
    ctx.emit("session.ended", { ...aboutSession(row), why, commands: row.commands, refused: row.refused });
  }
  const ids = rows.map(({ id }) => id);
  if (ids.length) ctx.after(() => visitsOf(services).end(ids, why));
  return rows;
}

/** The credential of a session that is over. */
async function letGo(ctx: Context, row: SessionRow) {
  const { tx, services } = ctx;
  const mine = eq(accountSessions.id, row.id);
  const held = await openHeld(ctx, { place: heldPlace(row.id), read: async () => row.held });
  const made = await endHeld(ctx, held);
  const { change } = rulesOf(row);
  if (!row.shown && change !== "after") {
    await tx.update(accountSessions).set({ held: null }).where(mine);
    return;
  }
  const [login] = row.accountId ? await tx.select().from(logins).where(eq(logins.id, row.accountId)) : [];
  const from = login && (await changersOf(ctx, onlySecret(login.settings)));
  for (const { id } of from?.rotations ?? []) {
    const cut = { cut: true, oldEndsAt: sql`case when ${rotations.oldEndsAt} is null then null else now() end` };
    await tx
      .update(rotations)
      .set({ askedBy: `${row.accountName}: session of ${row.holderName}`, nextTryAt: null, ...cut })
      .where(eq(rotations.id, id));
    await services.jobs.send(tx, "rotations.run", { id });
  }
  const owes = [...made, ...(from?.rotations ?? []).map(({ id }) => id)];
  await tx
    .update(accountSessions)
    .set({ held: null, owes, credential: owes.length ? "changing" : "failed" })
    .where(mine);
  if (!owes.length) await unchanged(ctx, row, "Nothing here can change it. Change it at the other side.");
}
/** Somebody has seen it, or may have. So people have to know that it still opens the door. */
async function unchanged(ctx: Context, row: SessionRow, problem: string) {
  ctx.emit("account.unchanged", { ...aboutSession(row), id: row.accountId ?? row.id, session: row.id, problem });
  const { row: project } = ctx.project;
  await inform({ tx: ctx.tx, jobs: ctx.services.jobs }, placeOf(project), await adminsOf(ctx.tx, project.id), {
    ...{ kind: "account-unchanged", about: row.id, data: { name: row.accountName, project: project.name } },
    page: `/projects/${project.slug}/accounts?view=sessions&session=${row.id}`,
  });
}
const placeOf = (row: Context["project"]["row"]) => ({ orgId: row.orgId, projectId: row.id });

const whoOf = (row: Pick<SessionRow, "id" | "accountName">, action?: string) => ({
  ...{ id: row.id, name: `Session: ${row.accountName}` },
  ...(action && { action }),
});
/** Ends one from outside of a request. */
export const endFromHere = (services: Services, row: SessionRow, why: AccountSessionEnd) =>
  asSystem(services, row, whoOf(row, "accountSessions.end"), async (ctx) => {
    const [ended] = await endSessions(ctx, eq(accountSessions.id, row.id), why, null);
    ctx.note({ target: row.accountName, session: row.id, why, holder: row.holderName });
    return ended;
  });

/** Hours that a new credential may take before people hear about it. */
const patience = 1;
/** Every minute: what no process looks after any more, credentials that are being changed, and old recordings. */
export async function dueSessions(services: Services) {
  const { system } = services;
  const late = await system
    .select()
    .from(accountSessions)
    .where(and(eq(accountSessions.state, "active"), overdue))
    .limit(1000);
  for (const row of late) await endFromHere(services, row, whyOverdue(row));

  const changing = await system
    .select()
    .from(accountSessions)
    .where(eq(accountSessions.credential, "changing"))
    .limit(1000);
  for (const row of changing) {
    const { rows } = await system.execute<{ left: number; problem: string | null }>(sql`
      select count(*)::int as left, min(coalesce(r.problem, l.problem)) as problem from unnest(${sql.param(row.owes)}::uuid[]) as owed (id)
      left join ${rotations} r on r.id = owed.id left join ${leases} l on l.id = owed.id
      where (r.id is not null and coalesce(r.rotated_at, '-infinity') < ${row.endedAt})
        or (l.id is not null and l.state <> 'ended')`);
    const { left = 0, problem = null } = rows[0] ?? {};
    const mine = eq(accountSessions.id, row.id);
    if (!left) await system.update(accountSessions).set({ credential: "changed", owes: [] }).where(mine);
    else if (row.endedAt && Date.now() - row.endedAt.getTime() > patience * 3_600_000)
      await asSystem(services, row, whoOf(row), async (ctx) => {
        const done = await ctx.tx
          .update(accountSessions)
          .set({ credential: "failed" })
          .where(and(mine, eq(accountSessions.credential, "changing")));
        if (done.rowCount) await unchanged(ctx, row, problem ?? "It takes too long.");
      });
  }
  // It may work later, when somebody has put it right.
  await system.execute(sql`
    update ${accountSessions} s set credential = 'changed', owes = '{}' where s.credential = 'failed' and s.owes <> '{}'
      and not exists (select from unnest(s.owes) as owed (id) left join ${rotations} r on r.id = owed.id
        left join ${leases} l on l.id = owed.id
        where (r.id is not null and coalesce(r.rotated_at, '-infinity') < s.ended_at) or (l.id is not null and l.state <> 'ended'))`);

  const old = and(isNotNull(accountSessions.keepUntil), lte(accountSessions.keepUntil, sql`now()`));
  const gone = await system
    .update(accountSessions)
    .set({ recorded: false })
    .where(and(old, accountSessions.recorded))
    .returning({ id: accountSessions.id });
  const ids = gone.map(({ id }) => id);
  if (ids.length) await system.delete(accountSessionParts).where(inArray(accountSessionParts.sessionId, ids));
}
