import { version } from "@hirz/config";
import { contract, type PlanName } from "@hirz/contracts";
import { accounts, serverEvents, serverPeople } from "@hirz/db";
import { desc, eq, lt, type SQL, sql } from "drizzle-orm";
import { record } from "../../core/audit";
import type { Actor, OpenContextWithActor } from "../../core/context";
import { done, notFound, Refusal } from "../../core/errors";
import { jobsSchema } from "../../core/jobs";
import { type Api, open } from "../../core/server";
import { addInvoice, monthsAfter, priceOf } from "../billing/engine";
import { sells } from "../billing/size";
import { addOrganization, close, daysUntilGone, inviteTo, type Stop, stop } from "../organizations";

type Visit = Omit<OpenContextWithActor, "actor"> & { actor: Actor | null };
type OrganizationRow = {
  id: string;
  name: string;
  slug: string;
  parentId: string | null;
  state: Stop["state"];
  reason: string | null;
  since: string | null;
  members: number;
  projects: number;
  secrets: number;
  plan: PlanName | null;
  createdAt: string;
};
type PersonRow = {
  id: string;
  name: string;
  email: string;
  administrator: boolean;
  blocked: boolean;
  secondFactor: boolean;
  organizations: number;
  lastSeenAt: string | null;
  createdAt: string;
};
const at = (time: string | Date) => new Date(time).toISOString();
const like = (text: string) => `%${text.replace(/[%_\\]/g, "\\$&")}%`;
const all = (conditions: (SQL | undefined | "" | false)[]) =>
  sql.join(
    conditions.filter((c): c is SQL => !!c),
    sql` and `,
  );

export function serverModule(api: Api) {
  const { system, settings } = api.services;

  /** Numbers only: who runs the server learns how big an organisation is, not what is in it. */
  async function organizationRows(where: SQL, limit = 1) {
    const { rows } = await system.execute<OrganizationRow>(sql`
      select o.id, o.name, o.slug, o.parent_id as "parentId", o.state, o.state_reason as reason, o.state_since as since,
        o.created_at as "createdAt",
        (select a.plan from accounts a where a.org_id = coalesce(o.parent_id, o.id)) as plan,
        (select count(*)::int from members m where m.org_id = o.id) as members,
        (select count(*)::int from projects p where p.org_id = o.id and p.deleted_at is null) as projects,
        (select count(*)::int from secrets s where s.org_id = o.id and s.deleted_at is null) as secrets
      from organizations o where ${where} order by o.id desc limit ${limit}`);
    return rows.map(({ since, ...row }) => ({
      ...row,
      plan: sells(api.services) ? (row.plan ?? "free") : null,
      deletedAt: row.state === "closed" && since ? daysUntilGone(new Date(since)) : null,
      createdAt: at(row.createdAt),
    }));
  }
  async function organization(id: string) {
    const [row] = await organizationRows(sql`o.id::text = ${id}`);
    if (!row) throw notFound("The organisation");
    return row;
  }
  async function personRows(where: SQL, limit = 1) {
    const { rows } = await system.execute<PersonRow>(sql`
      select u.id::text, u.name, u.email, u."createdAt", coalesce(u."twoFactorEnabled", false) as "secondFactor",
        coalesce(sp.administrator, false) as administrator, sp.blocked_at is not null as blocked,
        (select count(*)::int from members m where m.user_id = u.id::text) as organizations,
        (select max(s."updatedAt") from auth."session" s where s."userId" = u.id) as "lastSeenAt"
      from auth."user" u left join server_people sp on sp.user_id = u.id::text
      where ${where} order by u."createdAt" desc, u.id desc limit ${limit}`);
    return rows.map((row) => ({
      ...row,
      createdAt: at(row.createdAt),
      lastSeenAt: row.lastSeenAt && at(row.lastSeenAt),
    }));
  }
  async function person(id: string) {
    const [row] = await personRows(sql`u.id::text = ${id}`);
    if (!row) throw notFound("The person");
    return row;
  }

  /** Written twice: for the people who run the server, and in the organisation itself, so nothing happens behind its back. */
  const tell = (ctx: Visit, orgId: string, action: string, target: string, details = {}) =>
    record(system, {
      orgId,
      actor: ctx.actor!,
      action,
      outcome: "allowed",
      target,
      ip: ctx.request.ip,
      client: ctx.request.client,
      requestId: ctx.request.id,
      details: { ...details, server: true },
    });
  async function change(ctx: Visit, id: string, action: string, to: Stop) {
    const row = await organization(id);
    await stop(api.services, row.id, to);
    await tell(ctx, row.id, action, row.name, to.reason ? { reason: to.reason } : {});
    ctx.note({ target: row.name, ...(to.reason && { reason: to.reason }) });
    return organization(row.id);
  }

  api.group("server", contract.server, {
    overview: open(async () => {
      const { rows } = await system.execute<Record<string, number>>(sql`
        select (select count(*)::int from organizations) as organizations,
          (select count(*)::int from auth."user") as people,
          (select count(*)::int from projects where deleted_at is null) as projects,
          (select count(*)::int from secrets where deleted_at is null) as secrets,
          (select count(*)::int from machines) as machines,
          pg_database_size(current_database())::float8 as bytes`);
      const { rows: jobs } = await system.execute<{ waiting: number; late: number; failed: number }>(sql`
        select count(*) filter (where state in ('created', 'retry') and start_after <= now())::int as waiting,
          count(*) filter (where state in ('created', 'retry') and start_after < now() - interval '5 minutes')::int as late,
          count(*) filter (where state = 'failed' and completed_on > now() - interval '1 day')::int as failed
        from ${sql.identifier(jobsSchema)}.job`);
      const { bytes, ...counts } = rows[0]!;
      return {
        version,
        signUp: settings.HIRZ_SIGN_UP,
        mail: !!settings.SMTP_URL,
        counts: counts as {
          organizations: number;
          people: number;
          projects: number;
          secrets: number;
          machines: number;
        },
        databaseBytes: bytes!,
        jobs: jobs[0]!,
      };
    }),
    organizations: open(async (_, { query }) => {
      const where = all([
        sql`true`,
        query.after && sql`o.id::text < ${query.after}`,
        query.state && sql`o.state = ${query.state}`,
        query.search && sql`(o.name ilike ${like(query.search)} or o.slug ilike ${like(query.search)})`,
      ]);
      const rows = await organizationRows(where, query.limit + 1);
      const items = rows.slice(0, query.limit);
      return { items, next: rows.length > query.limit ? items.at(-1)!.id : null };
    }),
    makeOrganization: open(async (ctx, { body }) => {
      const { row, link } = await system.transaction(async (tx) => {
        const row = await addOrganization(api.services, tx, { ...body, parentId: null });
        const { link } = await inviteTo(api.services, tx, row, {
          email: body.owner,
          role: "owner",
          by: ctx.actor!.name,
        });
        return { row, link };
      });
      await tell(ctx as Visit, row.id, "server.makeOrganization", row.name, { owner: body.owner });
      ctx.note({ target: row.name, owner: body.owner });
      return { organization: await organization(row.id), link };
    }),
    suspendOrganization: open((ctx, { params, body }) =>
      change(ctx as Visit, params.organization, "server.suspendOrganization", {
        state: "suspended",
        reason: body.reason,
      }),
    ),
    closeOrganization: open(async (ctx, { params, body }) => {
      const row = await organization(params.organization);
      await close(api.services, row, body.name);
      await tell(ctx as Visit, row.id, "server.closeOrganization", row.name);
      ctx.note({ target: row.name });
      return organization(row.id);
    }),
    openOrganization: open((ctx, { params }) =>
      change(ctx as Visit, params.organization, "server.openOrganization", { state: "open", reason: null }),
    ),
    setPlan: open(async (ctx, { params, body }) => {
      const row = await organization(params.organization);
      if (row.parentId) throw new Refusal("invalid_request", "The parent organisation has the plan.");
      const { plan, cents, size } = body;
      await system.transaction(async (tx) => {
        await tx.insert(accounts).values({ orgId: row.id }).onConflictDoNothing();
        const [account] = await tx.select().from(accounts).where(eq(accounts.orgId, row.id)).for("update");
        const now = new Date();
        // Whoever pays already goes on paying on the same day, with the new sum from then on.
        const price = sells(api.services) ? priceOf({ cents }, plan) : 0;
        const starts = price > 0 && !account!.startedAt;
        await tx
          .update(accounts)
          .set({
            plan,
            cents,
            size,
            nextPlan: null,
            ...(starts && { startedAt: now, periodEnd: monthsAfter(now, 1) }),
            ...(!price && { startedAt: null, periodEnd: null }),
          })
          .where(eq(accounts.orgId, row.id));
        if (starts)
          await addInvoice(tx, row.id, { kind: "period", plan, cents: price, from: now, until: monthsAfter(now, 1) });
      });
      await tell(ctx as Visit, row.id, "server.setPlan", row.name, body);
      ctx.note({ target: row.name, ...body });
      return organization(row.id);
    }),
    people: open(async (_, { query }) => {
      const where = all([
        sql`true`,
        query.after &&
          sql`(u."createdAt", u.id) < (select l."createdAt", l.id from auth."user" l where l.id::text = ${query.after})`,
        query.administrators && sql`sp.administrator`,
        query.blocked && sql`sp.blocked_at is not null`,
        query.search && sql`(u.name ilike ${like(query.search)} or u.email ilike ${like(query.search)})`,
      ]);
      const rows = await personRows(where, query.limit + 1);
      const items = rows.slice(0, query.limit);
      return { items, next: rows.length > query.limit ? items.at(-1)!.id : null };
    }),
    updatePerson: open(async (ctx, { params, body }) => {
      const row = await person(params.person);
      const self = row.id === ctx.actor!.id;
      if (self) throw new Refusal("protected", "Somebody else who runs the server has to change this for you.");
      const next = { administrator: row.administrator, blocked: row.blocked, ...body };
      if (next.administrator && next.blocked)
        throw new Refusal("protected", "Somebody who runs the server cannot be blocked. Take that away first.");
      await system
        .insert(serverPeople)
        .values({ userId: row.id, administrator: next.administrator, blockedAt: next.blocked ? new Date() : null })
        .onConflictDoUpdate({
          target: serverPeople.userId,
          set: { administrator: next.administrator, blockedAt: next.blocked ? new Date() : null },
        });
      if (body.blocked) {
        await signOut(row.id);
        await api.services.jobs.send(system, "leases.sweep", {});
      }
      ctx.note({ target: row.email, ...body });
      return person(row.id);
    }),
    signOutPerson: open(async (ctx, { params }) => {
      const row = await person(params.person);
      await signOut(row.id);
      ctx.note({ target: row.email });
      return done;
    }),
    events: open(async (_, { query }) => {
      const rows = await system
        .select()
        .from(serverEvents)
        .where(query.after ? lt(serverEvents.id, query.after) : undefined)
        .orderBy(desc(serverEvents.id))
        .limit(query.limit + 1);
      const items = rows.slice(0, query.limit);
      return {
        items: items.map((row) => ({ ...row, actor: row.actorName, at: at(row.at) })),
        next: rows.length > query.limit ? items.at(-1)!.id : null,
      };
    }),
  });
  const signOut = (id: string) => system.execute(sql`delete from auth."session" where "userId"::text = ${id}`);
}
