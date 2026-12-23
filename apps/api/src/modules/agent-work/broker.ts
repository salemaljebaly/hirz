import { timingSafeEqual } from "node:crypto";
import { type AgentServiceKind, type AnswerInput, contract } from "@hirz/contracts";
import { hashToken, newToken, sha256 } from "@hirz/crypto";
import {
  agentAsks,
  agentBundleServices,
  agentBundleSkills,
  agentBundles,
  agentProxies,
  agentRequests,
  agentServices,
  agentSessions,
  agentSkills,
  inOrganization,
  isDuplicate,
  type Transaction,
  tokens,
} from "@hirz/db";
import { asc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { record } from "../../core/audit";
import type { Context } from "../../core/context";
import { done, notFound, Refusal } from "../../core/errors";
import { limit } from "../../core/limits";
import { type Api, open } from "../../core/server";
import { notBlocked } from "../../core/server-people";
import { hintOf } from "../tokens";
import { askOnce } from "./asks";
import { actorOf, openSession, placeOf, revisionOf } from "./open";
import { alive, eightHours, endSessions, makeSession, pick, type SessionRow, showSessions } from "./sessions";
import { settingsOf } from "./sources";

type ProxyRow = typeof agentProxies.$inferSelect;
/** Who asks: a proxy of an organisation, the one that serves them all, or one that serves a single session. */
type Prover = { proxy: ProxyRow } | { everybody: true } | { session: string; orgId: string };
/** Seconds without a word until a proxy counts as gone. */
const silent = 60;

export function brokerModule(api: Api) {
  const { services } = api;
  const { system, app, settings } = services;

  async function prove(proof: string): Promise<Prover> {
    const own = settings.HIRZ_PROXY_SECRET;
    // Both sides have the same length this way, and the time says nothing.
    if (own && timingSafeEqual(Buffer.from(sha256(own)), Buffer.from(sha256(proof)))) return { everybody: true };
    const hash = hashToken(proof);
    const [proxy] = await system.select().from(agentProxies).where(eq(agentProxies.hash, hash));
    if (proxy) return { proxy };
    const [session] = await system
      .select({ session: agentSessions.id, orgId: agentSessions.orgId })
      .from(agentSessions)
      .where(eq(agentSessions.keyHash, hash));
    if (session) return session;
    throw new Refusal("not_signed_in", "This proxy is not known here.");
  }
  /** Sessions that a proxy may know about. One that was made for a session also serves what that one starts. */
  const within = (prover: Prover): SQL =>
    "everybody" in prover
      ? sql`true`
      : "proxy" in prover
        ? sql`s.org_id = ${prover.proxy.orgId}`
        : sql`(s.org_id = ${prover.orgId} and exists (
            with recursive above as (
              select a.id, a.parent_id from tokens a where a.id = s.id
              union all select a.id, a.parent_id from tokens a join above on a.id = above.parent_id
            ) select from above where id = ${prover.session}))`;
  async function sessionOf(token: string, prover?: Prover): Promise<SessionRow> {
    const { rows } = await system.execute<{ id: string }>(sql`
      select s.id::text from agent_sessions s join tokens t on t.id = s.id
      join organizations o on o.id = s.org_id and o.state = 'open'
      where t.hash = ${hashToken(token)} and t.kind = 'session' and ${alive} and ${prover ? within(prover) : sql`true`}`);
    if (!rows[0]) throw new Refusal("not_signed_in", "This session is not known, or it has ended.");
    const [row] = await system
      .select()
      .from(agentSessions)
      .innerJoin(tokens, eq(tokens.id, agentSessions.id))
      .where(eq(agentSessions.id, rows[0].id));
    const { agent_sessions: session, tokens: own } = row!;
    return { ...session, name: own.name, expiresAt: own.expiresAt!, token: own };
  }
  const about = ({ ip, client, id }: { ip: string; client: string | null; id: string }) => ({
    ip,
    client,
    requestId: id,
  });

  api.group("broker", contract.broker, {
    hello: open(async (_, { body }) => {
      const prover = await prove(body.proof);
      if ("proxy" in prover) {
        const { address, version, fingerprint } = body;
        await system
          .update(agentProxies)
          .set({ address, version, fingerprint, seenAt: new Date() })
          .where(eq(agentProxies.id, prover.proxy.id));
      }
      return done;
    }),
    open: open(async (ctx, { body }) =>
      openSession(services, await sessionOf(body.token, await prove(body.proof)), ctx.request),
    ),
    check: open(async (_, { body }) => {
      const prover = await prove(body.proof);
      if (!body.sessions.length) return { sessions: [] };
      const { rows } = await system.execute<{ id: string; revision: number }>(sql`
        select s.id::text, b.revision from agent_sessions s join tokens t on t.id = s.id
        join agent_bundles b on b.id = s.bundle_id join projects p on p.id = s.project_id
        join organizations o on o.id = s.org_id and o.state = 'open'
        where ${inArray(sql`s.id`, body.sessions)} and ${within(prover)} and ${alive} and p.deleted_at is null
          and case t.principal_kind
            when 'user' then exists (select from members m where m.org_id = s.org_id and m.user_id = t.principal_id and m.suspended_at is null and ${notBlocked(sql`m.user_id`)})
            else exists (select from machines m where m.id::text = t.principal_id and m.disabled_at is null) end`);
      return { sessions: rows.map((row) => ({ id: row.id, revision: revisionOf(row) })) };
    }),
    ask: open(async (_, { body }) => {
      const session = await sessionOf(body.token, await prove(body.proof));
      const until = Date.now() + body.wait * 1000;
      for (;;) {
        const said = await inOrganization(app, session.orgId, (tx) => askOnce(services, tx, session, body));
        if (said.state !== "open") return said;
        // Between two looks no connection to the database is held.
        for (;;) {
          if (Date.now() >= until) return said;
          await Bun.sleep(400);
          const [now] = await system
            .select({ state: agentAsks.state })
            .from(agentAsks)
            .where(eq(agentAsks.id, said.id));
          if (now?.state === "expired" || !now) return { ...said, state: "expired" as const };
          if (now.state !== "open") break;
        }
      }
    }),
    report: open(async (_, { body }) => {
      const prover = await prove(body.proof);
      const ids = [...new Set(body.requests.map(({ session }) => session))];
      if (!ids.length) return done;
      const { rows } = await system.execute<{ id: string; org: string }>(
        sql`select s.id::text, s.org_id::text as org from agent_sessions s where ${inArray(sql`s.id`, ids)} and ${within(prover)}`,
      );
      const orgOf = new Map(rows.map(({ id, org }) => [id, org]));
      const known = body.requests.filter(({ session }) => orgOf.has(session));
      if (!known.length) return done;
      const now = Date.now();
      await system.transaction(async (tx) => {
        await tx.insert(agentRequests).values(
          known.map(({ session, at, ...request }) => ({
            ...request,
            orgId: orgOf.get(session)!,
            sessionId: session,
            // The clock of a proxy may be wrong, but nothing happens later than now.
            at: new Date(Math.min(now, Date.parse(at))),
          })),
        );
        for (const id of orgOf.keys()) {
          const own = known.filter(({ session }) => session === id);
          const refused = own.filter(({ outcome }) => outcome === "refused").length;
          await tx
            .update(agentSessions)
            .set({
              requests: sql`${agentSessions.requests} + ${own.length}`,
              refused: sql`${agentSessions.refused} + ${refused}`,
              seenAt: new Date(),
            })
            .where(eq(agentSessions.id, id));
        }
      });
      return done;
    }),
    setUp: open(async (_, { body }) => {
      const session = await sessionOf(body.token);
      return inOrganization(app, session.orgId, (tx) => setUp(tx, session));
    }),
    child: open(async (ctx, { body: { token, ...body } }) => {
      const parent = await sessionOf(token);
      await limit(system, `agent-child:${parent.id}`, 100, 3600);
      const { orgId: org, projectId: project, bundleId } = parent;
      if (!bundleId) throw notFound("The bundle");
      const principal = { kind: parent.token.principalKind, id: parent.token.principalId };
      const left = Math.floor((parent.expiresAt.getTime() - Date.now()) / 1000);
      const seconds = Math.min(left, body.seconds ?? eightHours);
      return inOrganization(app, org, async (tx) => {
        const made = await makeSession(
          tx,
          { org, project },
          principal,
          { id: bundleId, name: parent.bundleName },
          body,
          {
            services: await pick(tx, bundleId, body.services, parent.services),
            parentId: parent.id,
            expiresAt: new Date(Date.now() + seconds * 1000),
          },
        );
        const [shown] = await showSessions(tx, principal, sql`s.id = ${made.id}`);
        await record(tx, {
          ...{ orgId: org, projectId: project, action: "broker.child", outcome: "allowed", target: body.name },
          ...{ actor: actorOf(parent, shown!.holder.name), ...about(ctx.request) },
          details: { session: made.id, parent: parent.id, services: shown!.services, seconds },
        });
        return { ...shown!, token: made.token };
      });
    }),
    leave: open(async (ctx, { body }) => {
      const session = await sessionOf(body.token);
      await inOrganization(app, session.orgId, async (tx) => {
        const ended = await endSessions(services, tx, sql`s.id = ${session.id}`, session.name);
        await record(tx, {
          ...{ orgId: session.orgId, projectId: session.projectId, action: "broker.leave", outcome: "allowed" },
          ...{ target: session.name, actor: actorOf(session, ""), ...about(ctx.request) },
          details: { session: session.id, sessions: ended.length },
        });
      });
      return done;
    }),
  });

  /** What an agent may know. It has the places and never what opens them. */
  async function setUp(tx: Transaction, session: SessionRow): Promise<AnswerInput<typeof contract.broker.setUp>> {
    const [bundle] = session.bundleId
      ? await tx.select().from(agentBundles).where(eq(agentBundles.id, session.bundleId))
      : [];
    if (!bundle) throw notFound("The bundle");
    const rows = (
      await tx
        .select({ row: agentServices })
        .from(agentBundleServices)
        .innerJoin(agentServices, eq(agentServices.id, agentBundleServices.serviceId))
        .where(eq(agentBundleServices.bundleId, bundle.id))
        .orderBy(asc(agentServices.name))
    )
      .map(({ row }) => row)
      .filter(({ id }) => !session.services || session.services.includes(id));
    const skills = await tx
      .select({ name: agentSkills.name, description: agentSkills.description, text: agentSkills.text })
      .from(agentBundleSkills)
      .innerJoin(agentSkills, eq(agentSkills.id, agentBundleSkills.skillId))
      .where(eq(agentBundleSkills.bundleId, bundle.id))
      .orderBy(asc(agentSkills.name));
    return {
      ...{ id: session.id, name: session.name, task: session.task, expiresAt: session.expiresAt.toISOString() },
      variables: Object.assign({}, ...rows.map(({ variables }) => variables), bundle.variables),
      services: rows.map((row) => {
        const kind = row.kind as AgentServiceKind;
        const { hosts, host, port } = placeOf(kind, row.settings);
        const own = kind === "http" || kind === "mcp" ? undefined : settingsOf(kind, row.settings);
        const { username } = own ?? {};
        return {
          ...{ name: row.name, kind, asks: !!row.ask },
          about:
            kind === "mcp" ? settingsOf("mcp", row.settings).url : hosts.length ? hosts.join(", ") : `${host}:${port}`,
          database: own && "database" in own && own.database ? String(own.database) : null,
          username: typeof username === "string" ? username : null,
        };
      }),
      skills,
    };
  }

  const show = (row: ProxyRow) => ({
    ...{ id: row.id, name: row.name, hint: row.hint, address: row.address, version: row.version },
    fingerprint: row.fingerprint,
    online: !!row.seenAt && Date.now() - row.seenAt.getTime() < silent * 1000,
    seenAt: row.seenAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  });
  const fresh = () => {
    const token = newToken("hzx");
    return { token, kept: { hash: hashToken(token), hint: hintOf(token) } };
  };
  const proxyOf = async (ctx: Context, id: string) => {
    const [row] = await ctx.tx.select().from(agentProxies).where(sql`${agentProxies.id}::text = ${id}`).for("update");
    if (!row) throw notFound("The proxy");
    return row;
  };
  api.group("proxies", contract.proxies, {
    list: async (ctx) => ({
      items: (await ctx.tx.select().from(agentProxies).orderBy(asc(agentProxies.name))).map(show),
    }),
    create: async (ctx, { body }) => {
      const { token, kept } = fresh();
      const [row] = await ctx.tx
        .insert(agentProxies)
        .values({ orgId: ctx.org.id, name: body.name, ...kept })
        .returning()
        .catch((error) => {
          throw isDuplicate(error) ? new Refusal("already_exists", "There is a proxy with this name.") : error;
        });
      ctx.note({ target: body.name });
      return { ...show(row!), token };
    },
    newToken: async (ctx, { params }) => {
      const { id, name } = await proxyOf(ctx, params.proxy);
      const { token, kept } = fresh();
      const [row] = await ctx.tx
        .update(agentProxies)
        .set({ ...kept, seenAt: null, address: null, fingerprint: null })
        .where(eq(agentProxies.id, id))
        .returning();
      ctx.note({ target: name });
      return { ...show(row!), token };
    },
    delete: async (ctx, { params }) => {
      const row = await proxyOf(ctx, params.proxy);
      await ctx.tx.delete(agentProxies).where(eq(agentProxies.id, row.id));
      ctx.note({ target: row.name });
      return done;
    },
  });
}
