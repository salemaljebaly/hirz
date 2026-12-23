import { type AnswerInput, agentRequestOutcomes, type Body, contract } from "@hirz/contracts";
import { hashToken, newToken } from "@hirz/crypto";
import {
  agentAsks,
  agentBundleMembers,
  agentBundleServices,
  agentBundles,
  agentRequests,
  agentServices,
  agentSessions,
  groupMembers,
  projects,
  type Transaction,
  tokens,
} from "@hirz/db";
import { and, desc, eq, ilike, inArray, isNull, lt, or, type SQL, sql } from "drizzle-orm";
import type { Actor, Context, Services } from "../../core/context";
import { cutOffLeases } from "../../core/cut-off";
import { notFound, Refusal } from "../../core/errors";
import { limit } from "../../core/limits";
import type { Api } from "../../core/server";
import { hintOf } from "../tokens";

export type SessionRow = typeof agentSessions.$inferSelect & {
  name: string;
  expiresAt: Date;
  token: typeof tokens.$inferSelect;
};
/** A session that neither ended itself nor through anything that it was started by. `s` is the session and `t` its token. */
export const alive = sql`(t.revoked_at is null and t.expires_at > now() and not exists (
  with recursive above as (
    select a.id, a.parent_id, a.revoked_at, a.expires_at from tokens a where a.id = t.parent_id
    union all select a.id, a.parent_id, a.revoked_at, a.expires_at from tokens a join above on a.id = above.parent_id
  ) select from above where revoked_at is not null or expires_at <= now()))`;

export async function running(tx: Transaction, bundles: string[]): Promise<{ bundle: string; count: number }[]> {
  if (!bundles.length) return [];
  const { rows } = await tx.execute<{ bundle: string; count: number }>(sql`
    select s.bundle_id::text as bundle, count(*)::int as count from ${agentSessions} s join ${tokens} t on t.id = s.id
    where ${inArray(sql`s.bundle_id`, bundles)} and ${alive} group by 1`);
  return rows;
}

/** Ends sessions with everything they started. Credentials that were made for them go too. */
export async function endSessions(services: Pick<Services, "jobs">, tx: Transaction, which: SQL, by: string) {
  const { rows } = await tx.execute<{ id: string }>(sql`
    with recursive line as (
      select s.id from ${agentSessions} s join ${tokens} t on t.id = s.id where t.revoked_at is null and t.expires_at > now() and ${which}
      union select t.id from ${tokens} t join line on t.parent_id = line.id
    ), ended as (
      update ${tokens} set revoked_at = now() where id in (select id from line) and revoked_at is null returning id
    ) update ${agentSessions} set ended_at = now(), ended_by = ${by} where id in (select id from ended) returning id::text`);
  const ids = rows.map(({ id }) => id);
  if (!ids.length) return ids;
  await tx
    .update(agentAsks)
    .set({ state: "expired" })
    .where(and(inArray(agentAsks.sessionId, ids), inArray(agentAsks.state, ["open", "approved"])));
  await cutOffLeases(services, tx);
  return ids;
}

/** Whether somebody may start agents with a bundle: named in it, or in a group that is. */
export async function isMember(tx: Transaction, bundleId: string, { kind, id }: Actor["principal"]) {
  const [found] = await tx
    .select({ id: agentBundleMembers.bundleId })
    .from(agentBundleMembers)
    .where(
      and(
        eq(agentBundleMembers.bundleId, bundleId),
        or(
          and(eq(agentBundleMembers.kind, kind), eq(agentBundleMembers.principalId, id)),
          and(
            eq(agentBundleMembers.kind, "group"),
            sql`exists (select from ${groupMembers} g where g.group_id::text = ${agentBundleMembers.principalId}
              and g.principal_kind = ${kind} and g.principal_id = ${id})`,
          ),
        ),
      ),
    )
    .limit(1);
  return !!found;
}

type Start = Omit<Body<typeof contract.agentSessions.start>, "project" | "bundle">;
type Place = { org: string; project: string };
/** Stores a session. Everything that may not be more than something else was checked before. */
export async function makeSession(
  tx: Transaction,
  { org, project }: Place,
  principal: Actor["principal"],
  bundle: { id: string; name: string },
  { name, task }: Start,
  more: { services: string[] | null; parentId: string | null; expiresAt: Date },
) {
  const [token, key] = [newToken("hzn"), newToken("hzk")];
  const [row] = await tx
    .insert(tokens)
    .values({
      orgId: org,
      kind: "session",
      principalKind: principal.kind,
      principalId: principal.id,
      parentId: more.parentId,
      name,
      hash: hashToken(token),
      hint: hintOf(token),
      expiresAt: more.expiresAt,
    })
    .returning({ id: tokens.id });
  await tx.insert(agentSessions).values({
    id: row!.id,
    orgId: org,
    projectId: project,
    bundleId: bundle.id,
    bundleName: bundle.name,
    task,
    services: more.services,
    keyHash: hashToken(key),
  });
  return { id: row!.id, token, key };
}
/** Ids of services by the names that people use. */
export async function pick(tx: Transaction, bundleId: string, names: string[] | undefined, among: string[] | null) {
  if (!names) return among;
  const rows = await tx
    .select({ id: agentServices.id, name: agentServices.name })
    .from(agentBundleServices)
    .innerJoin(agentServices, eq(agentServices.id, agentBundleServices.serviceId))
    .where(eq(agentBundleServices.bundleId, bundleId));
  return names.map((name) => {
    const found = rows.find((row) => row.name === name && (!among || among.includes(row.id)));
    if (!found) throw notFound(`The service ${name}`);
    return found.id;
  });
}

type Shown = AnswerInput<typeof contract.agentSessions.get>;
type Listed = Omit<Shown, "createdAt" | "expiresAt" | "endedAt" | "seenAt"> &
  Record<"createdAt" | "expiresAt", Date> &
  Record<"endedAt" | "seenAt", Date | null>;
/** Sessions as people see them. `which` is about `s` and `t`. */
export async function showSessions(
  tx: Transaction,
  me: Actor["principal"] | null,
  which: SQL,
  most = 1,
): Promise<Shown[]> {
  const { rows } = await tx.execute<Listed>(sql`
    select s.id::text, t.name, s.task,
      case when ${alive} then 'running' when s.ended_at is not null then 'stopped' else 'expired' end as state,
      json_build_object('slug', p.slug, 'name', p.name) as project,
      json_build_object('id', s.bundle_id, 'name', s.bundle_name) as bundle,
      array(select a.name from agent_bundle_services b join agent_services a on a.id = b.service_id
        where b.bundle_id = s.bundle_id and (s.services is null or a.id = any(s.services)) order by 1) as services,
      json_build_object('kind', t.principal_kind, 'id', t.principal_id, 'name', coalesce(u.name, m.name, '')) as holder,
      (select r.id::text from agent_sessions r where r.id = t.parent_id) as parent,
      ${me ? sql`(t.principal_kind = ${me.kind} and t.principal_id = ${me.id})` : sql`false`} as mine,
      s.requests, s.refused,
      (select count(*)::int from agent_asks a where a.session_id = s.id and a.state = 'open' and a.expires_at > now()) as waiting,
      s.seen_at as "seenAt", s.created_at as "createdAt", t.expires_at as "expiresAt",
      coalesce(s.ended_at, case when not ${alive} then least(t.expires_at, now()) end) as "endedAt", s.ended_by as "endedBy"
    from agent_sessions s join tokens t on t.id = s.id join projects p on p.id = s.project_id
    left join auth."user" u on t.principal_kind = 'user' and u.id::text = t.principal_id
    left join machines m on t.principal_kind = 'machine' and m.id::text = t.principal_id
    where ${which} order by s.id desc limit ${most}`);
  const text = (at: Date | null) => at && new Date(at).toISOString();
  return rows.map((row) => ({
    ...row,
    createdAt: text(row.createdAt)!,
    expiresAt: text(row.expiresAt)!,
    seenAt: text(row.seenAt),
    endedAt: text(row.endedAt),
  }));
}
export const eightHours = 8 * 3600;

export function agentSessionsModule(api: Api) {
  const { services } = api;
  const { system } = services;

  /** Projects where somebody may stop the agents of others. */
  const keeps = async (ctx: Context): Promise<string[]> => {
    const all = await ctx.tx.select({ id: projects.id }).from(projects).where(isNull(projects.deletedAt));
    const found = await Promise.all(
      all.map(async ({ id }) => {
        const project = await ctx.openProject(id).catch((error) => {
          if (error instanceof Refusal) return;
          throw error;
        });
        return project?.can("bundles.manage") ? [id] : [];
      }),
    );
    return found.flat();
  };
  const mine = ({ actor: { principal } }: Context) =>
    sql`(t.principal_kind = ${principal.kind} and t.principal_id = ${principal.id})`;
  const visible = async (ctx: Context) => {
    const ids = await keeps(ctx);
    return ids.length ? sql`(${mine(ctx)} or ${inArray(sql`s.project_id`, ids)})` : mine(ctx);
  };
  const one = async (ctx: Context, id: string) => {
    const [found] = await showSessions(ctx.tx, ctx.actor.principal, sql`s.id::text = ${id} and ${await visible(ctx)}`);
    if (!found) throw notFound("The session");
    return found;
  };
  const projectNamed = async (tx: Transaction, name: string) => {
    const [row] = await tx
      .select()
      .from(projects)
      .where(and(isNull(projects.deletedAt), sql`${name} in (${projects.id}::text, ${projects.slug})`));
    return row;
  };

  api.group("agentSessions", contract.agentSessions, {
    list: async (ctx, { query }) => {
      const project = query.project ? await projectNamed(ctx.tx, query.project) : undefined;
      if (query.project && !project) throw notFound("The project");
      const which = [
        await visible(ctx),
        query.state === "running" ? alive : sql`not ${alive}`,
        ...(project ? [sql`s.project_id = ${project.id}`] : []),
        ...(query.after ? [sql`s.id::text < ${query.after}`] : []),
      ];
      const rows = await showSessions(ctx.tx, ctx.actor.principal, sql.join(which, sql` and `), query.limit + 1);
      const items = rows.slice(0, query.limit);
      return { items, next: rows.length > query.limit ? items.at(-1)!.id : null };
    },
    get: async (ctx, { params }) => one(ctx, params.session),
    start: async (ctx, { body: { project: projectName, bundle: bundleName, ...body } }) => {
      const { actor, tx } = ctx;
      if (actor.assumedBy) throw new Refusal("not_allowed", "Start agents as yourself.");
      await limit(system, `agent-session:${actor.principal.id}`, 300, 3600);
      const project = await projectNamed(tx, projectName);
      const [bundle] = project
        ? await tx
            .select()
            .from(agentBundles)
            .where(
              and(
                eq(agentBundles.projectId, project.id),
                sql`${bundleName} in (${agentBundles.id}::text, ${agentBundles.name})`,
              ),
            )
        : [];
      // Nobody learns that there is a bundle that is not for them.
      if (!project || !bundle || !(await isMember(tx, bundle.id, actor.principal))) throw notFound("The bundle");
      if (body.seconds && body.seconds > bundle.longest)
        throw new Refusal("invalid_request", `A session with ${bundle.name} lasts ${bundle.longest} seconds at most.`, {
          problems: [{ field: "body.seconds", problem: `At most ${bundle.longest}.` }],
        });
      const seconds = body.seconds ?? Math.min(eightHours, bundle.longest);
      const made = await makeSession(tx, { org: ctx.org.id, project: project.id }, actor.principal, bundle, body, {
        services: await pick(tx, bundle.id, body.services, null),
        // The token of a machine is short. Its agents end when the machine is switched off, and not with that token.
        parentId: actor.principal.kind === "user" ? (actor.tokenId ?? null) : null,
        expiresAt: new Date(Date.now() + seconds * 1000),
      });
      ctx.note({
        ...{ target: body.name, projectId: project.id, session: made.id, bundle: bundle.name, task: body.task },
        ...{ seconds, services: body.services },
      });
      return { ...(await one(ctx, made.id)), token: made.token, key: made.key };
    },
    stop: async (ctx, { params }) => {
      const { id, name, project } = await one(ctx, params.session);
      const ended = await endSessions(services, ctx.tx, sql`s.id = ${id}`, ctx.actor.name);
      const row = await projectNamed(ctx.tx, project.slug);
      ctx.note({ target: name, session: id, sessions: ended.length, ...(row && { projectId: row.id }) });
      return one(ctx, id);
    },
    stopAll: async (ctx, { body }) => {
      const project = body.project ? await projectNamed(ctx.tx, body.project) : undefined;
      if (body.project && !project) throw notFound("The project");
      const which = body.mine ? mine(ctx) : await visible(ctx);
      const ended = await endSessions(
        services,
        ctx.tx,
        project ? sql`${which} and s.project_id = ${project.id}` : which,
        ctx.actor.name,
      );
      ctx.note({ target: project?.name, sessions: ended.length });
      return { stopped: ended.length };
    },
    requests: async (ctx, { params, query }) => {
      const { id } = await one(ctx, params.session);
      const text = query.search && `%${query.search.replace(/[\\%_]/g, "\\$&")}%`;
      const rows = await ctx.tx
        .select()
        .from(agentRequests)
        .where(
          and(
            eq(agentRequests.sessionId, id),
            query.after ? lt(agentRequests.id, query.after) : undefined,
            query.outcome && agentRequestOutcomes.includes(query.outcome)
              ? eq(agentRequests.outcome, query.outcome)
              : undefined,
            text ? or(ilike(agentRequests.target, text), ilike(agentRequests.tool, text)) : undefined,
          ),
        )
        .orderBy(desc(agentRequests.id))
        .limit(query.limit + 1);
      const items = rows
        .slice(0, query.limit)
        .map(({ orgId: _, sessionId: __, at, ...row }) => ({ ...row, at: at.toISOString() }));
      return { items, next: rows.length > query.limit ? items.at(-1)!.id : null };
    },
  });
}
