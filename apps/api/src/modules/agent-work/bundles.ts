import { randomBytes } from "node:crypto";
import { type AgentServiceKind, type AnswerInput, agentServiceKinds, contract } from "@hirz/contracts";
import {
  agentBundleMembers,
  agentBundleServices,
  agentBundleSkills,
  agentBundles,
  agentServices,
  agentSkills,
  isDuplicate,
  type Transaction,
} from "@hirz/db";
import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import type { Context } from "../../core/context";
import { done, notFound, Refusal } from "../../core/errors";
import { readSettingsOf } from "../../core/hidden";
import type { Api } from "../../core/server";
import { endSessions, running } from "./sessions";
import { needSources, type ServiceRow, sourcesIn } from "./sources";

type BundleRow = typeof agentBundles.$inferSelect;
type Member = { kind: "user" | "group" | "machine"; id: string };
const byName = (id: string, own: { id: any; name: any }) => sql`${id} in (${own.id}::text, ${own.name})`;
const sameName = (error: unknown): never => {
  throw isDuplicate(error) ? new Refusal("already_exists", "This name is taken in this project.") : error;
};

/** Running sessions see within a second that something is different. The answer is how many there are. */
async function changed(tx: Transaction, ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  await tx
    .update(agentBundles)
    .set({ revision: sql`${agentBundles.revision} + 1`, updatedAt: new Date() })
    .where(inArray(agentBundles.id, ids));
  return (await running(tx, ids)).reduce((sum, { count }) => sum + count, 0);
}

export function agentBundlesModule(api: Api) {
  const { services } = api;
  const { keys } = services;

  const inProject = (ctx: Context) => ctx.project.row.id;
  const bundlesWith = async (tx: Transaction, serviceId: string) =>
    tx
      .select({ id: agentBundles.id, name: agentBundles.name })
      .from(agentBundleServices)
      .innerJoin(agentBundles, eq(agentBundles.id, agentBundleServices.bundleId))
      .where(eq(agentBundleServices.serviceId, serviceId))
      .orderBy(asc(agentBundles.name));
  const showService = async (ctx: Context, row: ServiceRow) => ({
    id: row.id,
    name: row.name,
    kind: row.kind as AgentServiceKind,
    settings: row.settings,
    variables: row.variables,
    ask: row.ask as AnswerInput<typeof contract.agentServices.create>["ask"],
    hook: row.hook as AnswerInput<typeof contract.agentServices.create>["hook"],
    bundles: await bundlesWith(ctx.tx, row.id),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
  const serviceOf = async (ctx: Context, id: string) => {
    const [row] = await ctx.tx
      .select()
      .from(agentServices)
      .where(and(eq(agentServices.projectId, inProject(ctx)), byName(id, agentServices)))
      .for("update");
    if (!row) throw notFound("The service");
    return row;
  };
  const readKind = (kind: AgentServiceKind, settings: Record<string, unknown>) => {
    const typed = readSettingsOf(agentServiceKinds[kind].settings, settings) as Record<string, unknown>;
    if (kind === "ssh" && !typed.password && !typed.privateKey)
      throw new Refusal("invalid_request", "SSH needs a private key or a password.", {
        problems: [{ field: "settings.privateKey", problem: "Choose a private key or a password." }],
      });
    return typed;
  };
  const newHook = async (ctx: Context, id: string) => {
    const key = `whsec_${randomBytes(32).toString("base64")}`;
    return { key, sealed: await keys.sealFor(ctx.tx, ctx.org.id, key, { "agent-hook": id }) };
  };

  api.group("agentServices", contract.agentServices, {
    list: async (ctx) => {
      const rows = await ctx.tx
        .select()
        .from(agentServices)
        .where(eq(agentServices.projectId, inProject(ctx)))
        .orderBy(asc(agentServices.name));
      return { items: await Promise.all(rows.map((row) => showService(ctx, row))) };
    },
    create: async (ctx, { body }) => {
      const settings = readKind(body.kind, body.settings);
      const reads = await needSources(ctx, settings);
      const id = Bun.randomUUIDv7();
      const made = body.hook && (await newHook(ctx, id));
      const [row] = await ctx.tx
        .insert(agentServices)
        .values({
          id,
          orgId: ctx.org.id,
          projectId: inProject(ctx),
          ...{ name: body.name, kind: body.kind, settings, variables: body.variables, ask: body.ask, hook: body.hook },
          sealed: made?.sealed ?? null,
          reads,
        })
        .returning()
        .catch(sameName);
      ctx.note({ target: body.name, kind: body.kind, settings, ask: body.ask, hook: body.hook?.url });
      return { ...(await showService(ctx, row!)), hookKey: made?.key ?? null };
    },
    update: async (ctx, { params, body }) => {
      const before = await serviceOf(ctx, params.service);
      const settings = body.settings
        ? readKind(before.kind as AgentServiceKind, body.settings)
        : (before.settings as Record<string, unknown>);
      // A new address is a new place for the credential to go to, so all of this is asked again.
      const reads = body.settings ? await needSources(ctx, settings) : before.reads;
      const made = body.hook && !before.hook ? await newHook(ctx, before.id) : null;
      const [row] = await ctx.tx
        .update(agentServices)
        .set({
          ...{ settings, reads, updatedAt: new Date() },
          ...(body.name && { name: body.name }),
          ...(body.variables && { variables: body.variables }),
          ...(body.ask !== undefined && { ask: body.ask }),
          ...(body.hook !== undefined && { hook: body.hook }),
          ...(body.hook === null && { sealed: null }),
          ...(made && { sealed: made.sealed }),
        })
        .where(eq(agentServices.id, before.id))
        .returning()
        .catch(sameName);
      const shown = await showService(ctx, row!);
      const sessions = await changed(
        ctx.tx,
        shown.bundles.map(({ id }) => id),
      );
      ctx.note({ target: before.name, ...body, sessions });
      return { ...shown, hookKey: made?.key ?? null, sessions };
    },
    check: async (ctx, { params }) => {
      const { settings } = await serviceOf(ctx, params.service);
      const problems: string[] = [];
      for (const source of sourcesIn(settings))
        await needSources(ctx, source).catch((error) => {
          if (!(error instanceof Refusal)) throw error;
          problems.push(error.message);
        });
      return { problems };
    },
    delete: async (ctx, { params }) => {
      const row = await serviceOf(ctx, params.service);
      const sessions = await changed(
        ctx.tx,
        (await bundlesWith(ctx.tx, row.id)).map(({ id }) => id),
      );
      await ctx.tx.delete(agentServices).where(eq(agentServices.id, row.id));
      ctx.note({ target: row.name, sessions });
      return { ...done, sessions };
    },
  });

  const showSkill = ({ updatedAt, ...row }: typeof agentSkills.$inferSelect) => ({
    ...{ id: row.id, name: row.name, description: row.description, text: row.text },
    updatedAt: updatedAt.toISOString(),
  });
  const skillOf = async (ctx: Context, id: string) => {
    const [row] = await ctx.tx
      .select()
      .from(agentSkills)
      .where(and(eq(agentSkills.projectId, inProject(ctx)), byName(id, agentSkills)))
      .for("update");
    if (!row) throw notFound("The instructions");
    return row;
  };
  api.group("skills", contract.skills, {
    list: async (ctx) => ({
      items: (
        await ctx.tx
          .select()
          .from(agentSkills)
          .where(eq(agentSkills.projectId, inProject(ctx)))
          .orderBy(asc(agentSkills.name))
      ).map(showSkill),
    }),
    create: async (ctx, { body }) => {
      const [row] = await ctx.tx
        .insert(agentSkills)
        .values({ orgId: ctx.org.id, projectId: inProject(ctx), ...body })
        .returning()
        .catch(sameName);
      ctx.note({ target: body.name });
      return showSkill(row!);
    },
    update: async (ctx, { params, body }) => {
      const before = await skillOf(ctx, params.skill);
      const [row] = await ctx.tx
        .update(agentSkills)
        .set({ ...body, updatedAt: new Date() })
        .where(eq(agentSkills.id, before.id))
        .returning()
        .catch(sameName);
      ctx.note({ target: before.name, fields: Object.keys(body) });
      return showSkill(row!);
    },
    delete: async (ctx, { params }) => {
      const row = await skillOf(ctx, params.skill);
      await ctx.tx.delete(agentSkills).where(eq(agentSkills.id, row.id));
      ctx.note({ target: row.name });
      return done;
    },
  });

  const bundleOf = async (ctx: Context, id: string) => {
    const [row] = await ctx.tx
      .select()
      .from(agentBundles)
      .where(and(eq(agentBundles.projectId, inProject(ctx)), byName(id, agentBundles)))
      .for("update");
    if (!row) throw notFound("The bundle");
    return row;
  };
  async function showBundles(tx: Transaction, rows: BundleRow[]) {
    if (!rows.length) return [];
    const ids = rows.map(({ id }) => id);
    const inThem = await tx
      .select({
        of: agentBundleServices.bundleId,
        id: agentServices.id,
        name: agentServices.name,
        kind: agentServices.kind,
      })
      .from(agentBundleServices)
      .innerJoin(agentServices, eq(agentServices.id, agentBundleServices.serviceId))
      .where(inArray(agentBundleServices.bundleId, ids))
      .orderBy(asc(agentServices.name));
    const skillsIn = await tx
      .select({ of: agentBundleSkills.bundleId, id: agentSkills.id, name: agentSkills.name })
      .from(agentBundleSkills)
      .innerJoin(agentSkills, eq(agentSkills.id, agentBundleSkills.skillId))
      .where(inArray(agentBundleSkills.bundleId, ids))
      .orderBy(asc(agentSkills.name));
    const { rows: people } = await tx.execute<Member & { of: string; name: string | null }>(sql`
      select m.bundle_id::text as of, m.kind, m.principal_id as id, coalesce(u.name, g.name, x.name) as name
      from ${agentBundleMembers} m
      left join auth."user" u on m.kind = 'user' and u.id::text = m.principal_id
      left join groups g on m.kind = 'group' and g.id::text = m.principal_id
      left join machines x on m.kind = 'machine' and x.id::text = m.principal_id
      where ${inArray(sql`m.bundle_id`, ids)} order by name`);
    const { rows: names } = await tx.execute<{ id: string; slug: string; name: string }>(
      sql`select id::text, slug, name from projects where ${inArray(
        sql`id`,
        rows.map(({ projectId }) => projectId),
      )}`,
    );
    const alive = await running(tx, ids);
    const own = <T extends { of: string }>(list: T[], id: string) =>
      list.filter(({ of }) => of === id).map(({ of: _, ...rest }) => rest);
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      project: names.find(({ id }) => id === row.projectId)!,
      services: own(inThem, row.id).map((one) => ({ ...one, kind: one.kind as AgentServiceKind })),
      skills: own(skillsIn, row.id),
      elsewhere: row.elsewhere,
      hosts: row.hosts,
      variables: row.variables,
      longest: row.longest,
      members: own(people, row.id).map((one) => ({ ...one, name: one.name ?? one.id })),
      running: alive.find(({ bundle }) => bundle === row.id)?.count ?? 0,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }
  /** What a bundle has besides its own fields. Only what is given changes. */
  const fill = async (
    ctx: Context,
    bundleId: string,
    { services: wanted, skills, members }: { services?: string[]; skills?: string[]; members?: Member[] },
  ) => {
    const { tx } = ctx;
    const orgId = ctx.org.id;
    /** People and scripts write names, the dashboard sends ids. */
    const known = async (table: typeof agentServices | typeof agentSkills, wanted: string[], what: string) => {
      if (!wanted.length) return [];
      const found = await tx
        .select({ id: table.id, name: table.name })
        .from(table)
        .where(
          and(
            eq(table.projectId, inProject(ctx)),
            or(inArray(sql`${table.id}::text`, wanted), inArray(table.name, wanted)),
          ),
        );
      if (wanted.some((one) => !found.some(({ id, name }) => one === id || one === name))) throw notFound(what);
      return found.map(({ id }) => id);
    };
    if (wanted) {
      const ids = await known(agentServices, wanted, "One of the services");
      await tx.delete(agentBundleServices).where(eq(agentBundleServices.bundleId, bundleId));
      if (ids.length)
        await tx.insert(agentBundleServices).values(ids.map((serviceId) => ({ orgId, bundleId, serviceId })));
    }
    if (skills) {
      const ids = await known(agentSkills, skills, "One of the instructions");
      await tx.delete(agentBundleSkills).where(eq(agentBundleSkills.bundleId, bundleId));
      if (ids.length) await tx.insert(agentBundleSkills).values(ids.map((skillId) => ({ orgId, bundleId, skillId })));
    }
    if (members) {
      const list = members.map(({ kind, id }) => sql`(${kind}, ${id})`);
      if (list.length) {
        const { rows } = await tx.execute<{ id: string }>(sql`
          select w.id from (values ${sql.join(list, sql`, `)}) as w(kind, id) where not (case w.kind
            when 'user' then exists (select from members m where m.user_id = w.id)
            when 'group' then exists (select from groups g where g.id::text = w.id)
            else exists (select from machines m where m.id::text = w.id) end)`);
        if (rows.length) throw notFound("One of the members");
      }
      await tx.delete(agentBundleMembers).where(eq(agentBundleMembers.bundleId, bundleId));
      if (list.length)
        await tx
          .insert(agentBundleMembers)
          .values(members.map(({ kind, id }) => ({ orgId, bundleId, kind, principalId: id })))
          .onConflictDoNothing();
    }
  };

  api.group("bundles", contract.bundles, {
    list: async (ctx) => {
      const rows = await ctx.tx
        .select()
        .from(agentBundles)
        .where(eq(agentBundles.projectId, inProject(ctx)))
        .orderBy(asc(agentBundles.name));
      return { items: await showBundles(ctx.tx, rows) };
    },
    mine: async (ctx) => {
      const { kind, id } = ctx.actor.principal;
      const rows = await ctx.tx
        .select()
        .from(agentBundles)
        .where(
          sql`exists (select from ${agentBundleMembers} m where m.bundle_id = ${agentBundles.id} and (
              (m.kind = ${kind} and m.principal_id = ${id}) or (m.kind = 'group' and exists (select from group_members g
                where g.group_id::text = m.principal_id and g.principal_kind = ${kind} and g.principal_id = ${id}))))
            and exists (select from projects p where p.id = ${agentBundles.projectId} and p.deleted_at is null)`,
        )
        .orderBy(asc(agentBundles.name));
      return {
        items: (await showBundles(ctx.tx, rows)).map(({ members: _, variables: __, ...row }) => row),
      };
    },
    create: async (ctx, { body: { services: wanted, skills, members: named, ...own } }) => {
      const { principal } = ctx.actor;
      // A bundle that nobody may use helps nobody. Whoever makes it tries it out first.
      const members = named.length ? named : [principal];
      const [row] = await ctx.tx
        .insert(agentBundles)
        .values({ orgId: ctx.org.id, projectId: inProject(ctx), ...own })
        .returning()
        .catch(sameName);
      await fill(ctx, row!.id, { services: wanted, skills, members });
      const [shown] = await showBundles(ctx.tx, [row!]);
      ctx.note({ target: own.name, ...own, services: shown!.services.map(({ name }) => name), members });
      return shown!;
    },
    update: async (ctx, { params, body: { services: wanted, skills, members, ...own } }) => {
      const before = await bundleOf(ctx, params.bundle);
      if (Object.keys(own).length)
        await ctx.tx.update(agentBundles).set(own).where(eq(agentBundles.id, before.id)).catch(sameName);
      await fill(ctx, before.id, {
        ...(wanted && { services: wanted }),
        ...(skills && { skills }),
        ...(members && { members }),
      });
      const sessions = await changed(ctx.tx, [before.id]);
      const [row] = await ctx.tx.select().from(agentBundles).where(eq(agentBundles.id, before.id));
      const [shown] = await showBundles(ctx.tx, [row!]);
      ctx.note({
        ...{ target: before.name, ...own, sessions },
        ...(wanted && { services: shown!.services.map(({ name }) => name) }),
        ...(members && { members }),
      });
      return { ...shown!, sessions };
    },
    delete: async (ctx, { params }) => {
      const row = await bundleOf(ctx, params.bundle);
      const ended = await endSessions(services, ctx.tx, sql`s.bundle_id = ${row.id}`, ctx.actor.name);
      await ctx.tx.delete(agentBundles).where(eq(agentBundles.id, row.id));
      ctx.note({ target: row.name, sessions: ended.length });
      return { ...done, sessions: ended.length };
    },
  });
}
