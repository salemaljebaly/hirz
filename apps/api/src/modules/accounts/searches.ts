import { type AnswerInput, accountSearchKinds, contract } from "@hirz/contracts";
import { accountSearches, connections, foundAccounts, isDuplicate, logins } from "@hirz/db";
import { findAccounts, hostOf, ProviderError, type SeenAccount } from "@hirz/providers";
import { and, asc, eq, gt, isNull, lte, or, type SQL, sql } from "drizzle-orm";
import { asSystem } from "../../core/as-system";
import type { Context, Services } from "../../core/context";
import { done, notFound, Refusal } from "../../core/errors";
import type { Api } from "../../core/server";
import { connectionFor, reasonOf, serviceOf } from "../connections";
import { adminsOf, inform } from "../notices";

type Shown = AnswerInput<typeof contract.accountSearches.run>;
type Row = typeof accountSearches.$inferSelect;
const who = { id: "account-search", name: "Account search", action: "accountSearches.run" };
const free = or(isNull(accountSearches.busyUntil), lte(accountSearches.busyUntil, sql`now()`));
/** What one search may bring home. */
const most = 100_000;
const iso = (date: Date | null) => date?.toISOString() ?? null;

export function searchRoutes(api: Api) {
  const { services } = api;
  const show = async (ctx: Context, only?: SQL): Promise<Shown[]> => {
    const count = (extra: SQL) =>
      sql<number>`(select count(*)::int from found_accounts f where f.search_id = account_searches.id and f.gone_at is null ${extra})`;
    const rows = await ctx.tx
      .select({
        row: accountSearches,
        connection: { id: connections.id, kind: connections.kind, name: connections.name },
        ...{ found: count(sql``), strong: count(sql`and f.strong`) },
        busy: sql<boolean>`coalesce(${accountSearches.busyUntil} > now(), false) or ${accountSearches.nextLookAt} <= now()`,
      })
      .from(accountSearches)
      .innerJoin(connections, eq(connections.id, accountSearches.connectionId))
      .where(and(eq(accountSearches.projectId, ctx.project.row.id), only))
      .orderBy(asc(accountSearches.name));
    return rows.map(({ row, busy, ...rest }) => ({
      ...{ id: row.id, name: row.name, days: row.days, problem: row.problem, ...rest },
      state: busy ? (row.lastLookAt ? "looking" : "new") : row.problem ? "failing" : "done",
      ...{ lastLookAt: iso(row.lastLookAt), createdAt: row.createdAt.toISOString() },
    }));
  };
  const searchOf = async (ctx: Context, id: string): Promise<Row> => {
    const [row] = await ctx.tx
      .select()
      .from(accountSearches)
      .where(and(eq(accountSearches.projectId, ctx.project.row.id), sql`${accountSearches.id}::text = ${id}`))
      .for("update");
    if (!row) throw notFound("The search");
    return row;
  };
  const start = async (ctx: Context, id: string) => {
    await services.jobs.send(ctx.tx, "accounts.search", { id });
    return (await show(ctx, eq(accountSearches.id, id)))[0]!;
  };

  api.group("accountSearches", contract.accountSearches, {
    list: async (ctx) => ({ items: await show(ctx) }),
    create: async (ctx, { body: { name, connection, days } }) => {
      const { id: connectionId, kind } = await connectionFor(ctx, connection);
      if (!accountSearchKinds.some((one) => one === kind))
        throw new Refusal("invalid_request", "Nobody can look for accounts there.", {
          problems: [{ field: "body.connection", problem: "This connection cannot say who has an account." }],
        });
      const { orgId, id: projectId } = ctx.project.row;
      const [row] = await ctx.tx
        .insert(accountSearches)
        .values({ orgId, projectId, connectionId, name, days })
        .returning()
        .catch((error) => {
          throw isDuplicate(error) ? new Refusal("already_exists", `There is a search ${name} already.`) : error;
        });
      ctx.note({ target: name, days });
      return start(ctx, row!.id);
    },
    run: async (ctx, { params }) => {
      const row = await searchOf(ctx, params.search);
      ctx.note({ target: row.name });
      await ctx.tx.update(accountSearches).set({ nextLookAt: sql`now()` }).where(eq(accountSearches.id, row.id));
      return start(ctx, row.id);
    },
    found: async (ctx, { params, query: { limit, after, search, strong } }) => {
      const { id, connectionId } = await searchOf(ctx, params.search);
      const like = search && `%${search.replace(/[\\%_]/g, "\\$&")}%`;
      const rows = await ctx.tx
        .select()
        .from(foundAccounts)
        .where(
          and(
            eq(foundAccounts.searchId, id),
            strong ? eq(foundAccounts.strong, true) : undefined,
            like ? sql`(${foundAccounts.name} ilike ${like} or ${foundAccounts.about} ilike ${like})` : undefined,
            after ? gt(foundAccounts.id, after) : undefined,
          ),
        )
        .orderBy(asc(foundAccounts.id))
        .limit(limit + 1);
      const [connection] = await ctx.tx.select().from(connections).where(eq(connections.id, connectionId));
      const known = await knownThere(ctx, connection!);
      const items = rows.slice(0, limit);
      return {
        items: items.map(({ orgId: _, searchId: __, externalId: ___, ...one }) => ({
          ...one,
          account: known.get(one.name.toLowerCase()) ?? null,
          ...{ changedAt: iso(one.changedAt), usedAt: iso(one.usedAt), goneAt: iso(one.goneAt) },
          firstSeenAt: one.firstSeenAt.toISOString(),
        })),
        next: rows.length > limit ? items.at(-1)!.id : null,
      };
    },
    delete: async (ctx, { params }) => {
      const row = await searchOf(ctx, params.search);
      await ctx.tx.delete(accountSearches).where(eq(accountSearches.id, row.id));
      ctx.note({ target: row.name });
      return done;
    },
  });
}

/** Accounts here that lead to the same place, by the name that one signs in with. */
async function knownThere(ctx: Context, connection: typeof connections.$inferSelect) {
  const host = hostOf(connection.kind, connection.settings);
  const rows = await ctx.tx.select().from(logins).where(eq(logins.projectId, ctx.project.row.id));
  return new Map(
    rows.flatMap(({ id, name, kind, settings }) => {
      const { username, host: at } = settings as { username?: unknown; host?: string };
      if (typeof username !== "string") return [];
      // An account of a directory opens many machines, so there is no host to compare.
      const same = connection.kind === "ldap" ? kind === "windows-ad" : at?.toLowerCase() === host;
      return same ? [[username.toLowerCase(), { id, name }] as const] : [];
    }),
  );
}

async function keep(ctx: Context, row: Row, seen: SeenAccount[]) {
  const [now] = await ctx.tx.select().from(accountSearches).where(eq(accountSearches.id, row.id)).for("update");
  if (!now) return;
  const known = new Set(
    (
      await ctx.tx
        .select({ id: foundAccounts.externalId })
        .from(foundAccounts)
        .where(and(eq(foundAccounts.searchId, row.id), isNull(foundAccounts.goneAt)))
    ).map(({ id }) => id),
  );
  const all = [...new Map(seen.map((one) => [one.id, one])).values()].slice(0, most);
  const at = new Date();
  for (let i = 0; i < all.length; i += 1000)
    await ctx.tx
      .insert(foundAccounts)
      .values(
        all
          .slice(i, i + 1000)
          .map(({ id, ...one }) => ({ ...one, externalId: id, searchId: row.id, orgId: row.orgId })),
      )
      .onConflictDoUpdate({
        target: [foundAccounts.searchId, foundAccounts.externalId],
        set: {
          ...Object.fromEntries(
            ["name", "about", "strong", "enabled", "service", "changed_at"].map((field) => [
              field.replace(/_a/, "A"),
              sql.raw(`excluded.${field}`),
            ]),
          ),
          // Some only know who is there right now. What was seen before still holds.
          usedAt: sql`greatest(excluded.used_at, found_accounts.used_at)`,
          goneAt: null,
        },
      });
  const there = sql.param(all.map(({ id }) => id));
  await ctx.tx
    .update(foundAccounts)
    .set({ goneAt: at })
    .where(
      and(
        ...[eq(foundAccounts.searchId, row.id), isNull(foundAccounts.goneAt)],
        sql`${foundAccounts.externalId} <> all(${there}::text[])`,
      ),
    );
  await ctx.tx
    .delete(foundAccounts)
    .where(and(eq(foundAccounts.searchId, row.id), sql`${foundAccounts.goneAt} < now() - interval '90 days'`));
  const over = seen.length > most ? `Only the first ${most} of ${seen.length} are here.` : null;
  await ctx.tx
    .update(accountSearches)
    .set({ busyUntil: null, lastLookAt: at, problem: over, nextLookAt: next(now) })
    .where(eq(accountSearches.id, row.id));
  const added = all.filter(({ id }) => !known.has(id));
  ctx.note({ target: row.name, found: all.length, new: added.length });
  // What is there the first time is no news. What turns up later may be somebody's back door.
  if (!row.lastLookAt || !added.length) return;
  const data = { id: row.id, name: row.name, count: added.length, strong: added.filter(({ strong }) => strong).length };
  ctx.emit("accounts.found", { ...data, names: added.slice(0, 20).map(({ name }) => name) });
  const { orgId, projectId } = row;
  await inform({ tx: ctx.tx, jobs: ctx.services.jobs }, { orgId, projectId }, await adminsOf(ctx.tx, projectId), {
    kind: "accounts-found",
    about: `${row.id}/${at.toISOString()}`,
    data: { name: row.name, project: ctx.project.row.name, count: String(added.length) },
    page: `/projects/${ctx.project.row.slug}/accounts?view=found`,
  });
}
const next = ({ days }: Row) => sql`now() + ${days} * interval '1 day'`;

/** Asks who is there, and writes it down. Asking takes its time, so it holds no transaction. */
export async function runAccountSearch(services: Services, { id }: { id: string }) {
  const { system } = services;
  const [row] = await system
    .update(accountSearches)
    .set({ busyUntil: sql`now() + interval '25 minutes'` })
    .where(and(eq(accountSearches.id, id), free, lte(accountSearches.nextLookAt, sql`now()`)))
    .returning();
  if (!row) return;
  try {
    const [connection] = await system.select().from(connections).where(eq(connections.id, row.connectionId));
    const seen = await findAccounts(connection!.kind, await serviceOf(services, system, connection!));
    await asSystem(services, { orgId: row.orgId, projectId: row.projectId }, who, (ctx) => keep(ctx, row, seen));
  } catch (error) {
    if (!(error instanceof ProviderError || error instanceof Refusal))
      services.log.error("A search for accounts failed", { search: id, error });
    await system
      .update(accountSearches)
      .set({ problem: reasonOf(error).slice(0, 500), busyUntil: null, nextLookAt: sql`now() + interval '1 hour'` })
      .where(eq(accountSearches.id, id));
  }
}
export async function dueAccountSearches({ system, jobs }: Services) {
  const rows = await system
    .select({ id: accountSearches.id })
    .from(accountSearches)
    .where(
      and(
        ...[lte(accountSearches.nextLookAt, sql`now()`), free],
        sql`exists (select from projects p where p.id = ${accountSearches.projectId} and p.deleted_at is null)`,
      ),
    )
    .limit(1000);
  for (const { id } of rows) await jobs.send(system, "accounts.search", { id });
}
