import { createHash } from "node:crypto";
import { type AgentServiceKind, type Answer, type AnswerInput, type Body, contract } from "@hirz/contracts";
import { agentAsks, agentServices, type Transaction } from "@hirz/db";
import { and, desc, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { Context, Services } from "../../core/context";
import { notFound, Refusal } from "../../core/errors";
import type { Api } from "../../core/server";
import { adminsOf, inform, peopleIn } from "../notices";
import type { SessionRow } from "./sessions";

type Asked = Answer<typeof contract.agentAsks.get>["request"];
type AskRow = typeof agentAsks.$inferSelect;
type Approvers = AskRow["approvers"];
/** How long somebody has to decide, and how long an approval waits for the agent to come back, in seconds. */
const times = { open: 3600, approved: 900, refused: 900 };
const place = (id: string) => ({ "agent-ask": id });

/**
 * Headers that differ each time the same request is sent. They say nothing
 * about what will happen, so a second try is still the same request.
 */
const volatile =
  /^(user-agent|accept|accept-(encoding|language|charset)|date|x-amz-date|authorization|traceparent|tracestate|baggage|x-request-id|x-correlation-id|idempotency-key|x-stainless-.*|content-length|connection|.*-retry-count|.*-timeout)$/i;
/** What was asked, without what a second try changes. */
export function digestOf(service: string, { method, url, headers, body, bodyIsText }: Asked, kind: AgentServiceKind) {
  const kept = headers
    .filter(([name]) => !volatile.test(name))
    .map(([name, value]) => [name.toLowerCase(), value])
    .sort(([a, x], [b, y]) => (a === b ? (x! < y! ? -1 : 1) : a! < b! ? -1 : 1));
  const own = kind === "mcp" && bodyIsText ? withoutNumbers(body) : body;
  return createHash("sha256")
    .update(JSON.stringify([service, method, url, kept, own, bodyIsText]))
    .digest("hex");
}
/** Messages of MCP are numbered. The number is not part of what is asked for. */
function withoutNumbers(body: string): string {
  try {
    const one = (message: any) => {
      const { id: _, ...rest } = message;
      if (rest.params?._meta) {
        const { progressToken: __, ...meta } = rest.params._meta;
        rest.params = { ...rest.params, _meta: meta };
      }
      return rest;
    };
    const read = JSON.parse(body);
    return JSON.stringify(Array.isArray(read) ? read.map(one) : one(read));
  } catch {
    return body;
  }
}

/** Nobody named: the person whose agent it is, or for a machine whoever runs the project. */
const usual = async (tx: Transaction, { token, projectId }: SessionRow): Promise<Approvers> =>
  token.principalKind === "user"
    ? [{ kind: "user", id: token.principalId }]
    : (await adminsOf(tx, projectId)).map((id) => ({ kind: "user", id }));

/** Finds the answer to exactly this request, or asks for one. An approval is handed out once. */
export async function askOnce(
  services: Services,
  tx: Transaction,
  session: SessionRow,
  { service: serviceId, title, request }: Pick<Body<typeof contract.broker.ask>, "service" | "title" | "request">,
): Promise<{ id: string; state: AskRow["state"]; note: string | null }> {
  const { orgId, projectId, id: sessionId } = session;
  const [service] = await tx
    .select()
    .from(agentServices)
    .where(and(eq(agentServices.id, serviceId), eq(agentServices.projectId, projectId)));
  if (!service) throw notFound("The service");
  const kind = service.kind as AgentServiceKind;
  const digest = digestOf(service.id, request, kind);
  // Two tries of the same request at once share one question.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${sessionId}/${digest}`}, 0))`);
  const [known] = await tx
    .select()
    .from(agentAsks)
    .where(
      and(
        eq(agentAsks.sessionId, sessionId),
        eq(agentAsks.digest, digest),
        inArray(agentAsks.state, ["open", "approved", "refused"]),
        sql`${agentAsks.expiresAt} > now()`,
      ),
    )
    .orderBy(desc(agentAsks.id))
    .limit(1);
  if (known) {
    if (known.state === "approved") await tx.update(agentAsks).set({ state: "used" }).where(eq(agentAsks.id, known.id));
    return { id: known.id, state: known.state, note: known.note };
  }
  const waiting = await tx.$count(agentAsks, and(eq(agentAsks.sessionId, sessionId), eq(agentAsks.state, "open")));
  if (waiting >= 50)
    throw new Refusal("too_many_requests", "50 requests of this agent wait for a person already.", { waiting });
  const id = Bun.randomUUIDv7();
  const named = (service.ask as { approvers?: Approvers } | null)?.approvers ?? [];
  const approvers = named.length ? named : await usual(tx, session);
  await tx.insert(agentAsks).values({
    ...{
      id,
      orgId,
      projectId,
      sessionId,
      serviceId: service.id,
      service: service.name,
      kind,
      title,
      digest,
      approvers,
    },
    sealed: await services.keys.sealFor(tx, orgId, JSON.stringify(request), place(id)),
    expiresAt: new Date(Date.now() + times.open * 1000),
  });
  const of = (wanted: "user" | "group") => approvers.filter(({ kind }) => kind === wanted).map(({ id }) => id);
  await inform(
    { tx, jobs: services.jobs },
    { orgId, projectId },
    [...of("user"), ...(await peopleIn(tx, of("group")))],
    {
      kind: "agent-asks",
      about: id,
      data: { agent: session.name, title, place: service.name },
      page: `/approvals/${id}`,
    },
  );
  return { id, state: "open", note: null };
}

type Shown = AnswerInput<typeof contract.agentAsks.list>["items"][number];
export function agentAsksModule(api: Api) {
  const { services } = api;
  /** Approvers, and the person whose agent it is, see a question. Only approvers decide. */
  const visible = ({ actor: { principal } }: Context) => {
    if (principal.kind !== "user") return { decides: sql<boolean>`false`, sees: sql`false` };
    const decides = sql<boolean>`exists (select from jsonb_array_elements(a.approvers) x where
      (x->>'kind' = 'user' and x->>'id' = ${principal.id}) or (x->>'kind' = 'group' and exists (select from group_members g
        where g.group_id::text = x->>'id' and g.principal_kind = 'user' and g.principal_id = ${principal.id})))`;
    return { decides, sees: sql`(${decides} or (t.principal_kind = 'user' and t.principal_id = ${principal.id}))` };
  };
  const find = async (ctx: Context, which: SQL, most: number): Promise<Shown[]> => {
    const { decides, sees } = visible(ctx);
    const { rows } = await ctx.tx.execute<
      Omit<Shown, "createdAt" | "expiresAt" | "decidedAt"> & {
        createdAt: Date;
        expiresAt: Date;
        decidedAt: Date | null;
      }
    >(sql`
      select a.id::text, case when a.state in ('open', 'approved') and a.expires_at <= now() then 'expired' else a.state end as state,
        json_build_object('id', s.id, 'name', t.name, 'task', s.task, 'holder', coalesce(u.name, m.name, '')) as session,
        json_build_object('slug', p.slug, 'name', p.name) as project,
        a.service, a.kind, a.title, ${decides} as "mayDecide",
        a.created_at as "createdAt", a.expires_at as "expiresAt", a.decided_at as "decidedAt", d.name as "decidedBy", a.note
      from agent_asks a join agent_sessions s on s.id = a.session_id join tokens t on t.id = s.id join projects p on p.id = a.project_id
      left join auth."user" u on t.principal_kind = 'user' and u.id::text = t.principal_id
      left join auth."user" d on d.id::text = a.decided_by
      left join machines m on t.principal_kind = 'machine' and m.id::text = t.principal_id
      where ${sees} and ${which} order by a.id desc limit ${most}`);
    const text = (at: Date | null) => at && new Date(at).toISOString();
    return rows.map((row) => ({
      ...row,
      createdAt: text(row.createdAt)!,
      expiresAt: text(row.expiresAt)!,
      decidedAt: text(row.decidedAt),
    }));
  };
  const one = async (ctx: Context, id: string) => {
    const [found] = await find(ctx, sql`a.id::text = ${id}`, 1);
    if (!found) throw notFound("The question");
    return found;
  };

  api.group("agentAsks", contract.agentAsks, {
    list: async (ctx, { query }) => {
      const open = sql`(a.state = 'open' and a.expires_at > now())`;
      const which = sql`${query.state === "open" ? open : sql`not ${open}`} and ${query.after ? sql`a.id::text < ${query.after}` : sql`true`}`;
      const rows = await find(ctx, which, query.limit + 1);
      const items = rows.slice(0, query.limit);
      return { items, next: rows.length > query.limit ? items.at(-1)!.id : null };
    },
    get: async (ctx, { params }) => {
      const shown = await one(ctx, params.ask);
      const [row] = await ctx.tx.select().from(agentAsks).where(eq(agentAsks.id, shown.id));
      const opened = await services.keys.openFor(ctx.tx, ctx.org.id, row!.sealed, place(row!.id));
      return { ...shown, request: JSON.parse(opened.toString()) };
    },
    decide: async (ctx, { params, body: { decision, note } }) => {
      const { actor, tx } = ctx;
      // A program with a token of this person could be the agent itself.
      if (!actor.sessionId || actor.assumedBy)
        throw new Refusal("not_allowed", "Decide this signed in to the dashboard, as yourself.");
      const shown = await one(ctx, params.ask);
      if (!shown.mayDecide) throw new Refusal("not_allowed", "Somebody else decides about this one.");
      const approve = decision === "approve";
      const [row] = await tx
        .update(agentAsks)
        .set({
          state: approve ? "approved" : "refused",
          decidedBy: actor.id,
          decidedAt: new Date(),
          note: note || null,
          expiresAt: new Date(Date.now() + times[approve ? "approved" : "refused"] * 1000),
        })
        .where(and(eq(agentAsks.id, shown.id), eq(agentAsks.state, "open"), sql`${agentAsks.expiresAt} > now()`))
        .returning();
      if (!row) throw new Refusal("conflict", "This question is closed already.");
      ctx.note({
        ...{ target: shown.title, projectId: row.projectId, decision, session: row.sessionId, digest: row.digest },
        ...(note && { note }),
      });
      return one(ctx, row.id);
    },
  });
}
