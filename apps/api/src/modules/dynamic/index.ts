import {
  type AnswerInput,
  contract,
  type DynamicKind,
  type DynamicSettings,
  dynamicFacts,
  dynamicKinds,
} from "@hirz/contracts";
import { connections, dynamicSecrets, environments, isDuplicate, leases, outer } from "@hirz/db";
import { dynamicChoices, prepared } from "@hirz/providers/services";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { refuse } from "../../core/access";
import type { Context } from "../../core/context";
import { done, notFound, Refusal } from "../../core/errors";
import { keepHidden, readSettingsOf, sealHidden, split } from "../../core/hidden";
import type { Api } from "../../core/server";
import { connectionFor, patient, reasonOf, serviceOf, toRefusal } from "../connections";
import { environmentOf, needFolder } from "../secrets/places";
import { type DynamicRow, hiddenOf, issueLease, type LeaseRow, moveEnd, takeAway } from "./engine";

type Found = { row: DynamicRow; environment: string; connection: { id: string; name: string } | null; active: number };
type Action = "dynamic.read" | "dynamic.lease" | "dynamic.manage";

export function dynamicModule(api: Api) {
  const { services } = api;
  const fields = {
    row: dynamicSecrets,
    environment: environments.slug,
    connection: { id: connections.id, name: connections.name },
    active: sql<number>`(select count(*)::int from ${leases} l where l.dynamic_id = ${outer(dynamicSecrets.id)} and l.state in ('active', 'ending'))`,
  };
  const find = (ctx: Context, id?: string): Promise<Found[]> =>
    ctx.tx
      .select(fields)
      .from(dynamicSecrets)
      .innerJoin(environments, eq(environments.id, dynamicSecrets.environmentId))
      .leftJoin(connections, eq(connections.id, dynamicSecrets.connectionId))
      .where(
        and(
          eq(dynamicSecrets.projectId, ctx.project.row.id),
          // Programs know it by its name.
          id === undefined ? undefined : sql`${id} in (${dynamicSecrets.id}::text, ${dynamicSecrets.name})`,
        ),
      )
      .orderBy(asc(dynamicSecrets.name));
  const show = ({ row, environment, connection, active }: Found): AnswerInput<typeof contract.dynamic.get> => {
    const { fields, renews, ends } = dynamicFacts(row.kind as DynamicKind, row.settings);
    return {
      id: row.id,
      name: row.name,
      kind: row.kind as DynamicKind,
      connection,
      environment,
      path: row.path,
      settings: row.settings,
      hasSecret: !!row.sealed,
      publicKey: row.publicKey,
      usual: row.usual,
      longest: row.longest,
      fields: [...fields],
      renews,
      ends,
      active,
      createdAt: row.createdAt.toISOString(),
    };
  };
  const showLease = (row: LeaseRow): AnswerInput<typeof contract.dynamic.end> => ({
    id: row.id,
    dynamic: { id: row.dynamicId, name: row.dynamicName, kind: row.kind as DynamicKind },
    environment: row.environment,
    path: row.path,
    name: row.name,
    holder: { kind: row.holderKind, id: row.principalId, name: row.holderName },
    state: row.state,
    problem: row.problem,
    renews: row.state === "active" && row.latest > row.expiresAt,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    latest: row.latest.toISOString(),
    endedAt: row.endedAt?.toISOString() ?? null,
  });
  const one = async (ctx: Context, id: string, action: Action): Promise<Found> => {
    const [found] = await find(ctx, id);
    const place = found && { environment: found.environment, path: found.row.path };
    // Whoever may not even see it is not told that it is there.
    if (!found || !(ctx.project.can("dynamic.read", place) || ctx.project.can(action, place)))
      throw notFound("The dynamic secret");
    if (!ctx.project.can(action, place)) refuse(action, place);
    return found;
  };
  /** One's own lease, or any for whoever manages the dynamic secret. */
  const leaseOf = async (ctx: Context, id: string): Promise<LeaseRow> => {
    const [row] = await ctx.tx
      .select()
      .from(leases)
      .where(and(eq(leases.projectId, ctx.project.row.id), sql`${leases.id}::text = ${id}`))
      .for("update");
    if (!row) throw notFound("The lease");
    const place = { environment: row.environment, path: row.path };
    const { kind, id: me } = ctx.actor.principal;
    const mine = row.principalKind === kind && row.principalId === me;
    if (!(mine && ctx.project.can("dynamic.lease", place)) && !ctx.project.can("dynamic.manage", place)) {
      if (!ctx.project.can("dynamic.read", place)) throw notFound("The lease");
      refuse("dynamic.manage", place);
    }
    return row;
  };
  const needConnection = async (ctx: Context, id: string | null, kind: DynamicKind) => {
    const { title, connection: fitting }: { title: string; connection: readonly string[] } = dynamicKinds[kind];
    const wrong = (problem: string) =>
      new Refusal("invalid_request", `${title} needs another connection.`, {
        problems: [{ field: "body.connection", problem }],
      });
    if (!fitting.length) {
      if (id) throw wrong("Leave it out. Nobody else is asked.");
      return;
    }
    const connection = id ? await connectionFor(ctx, id) : undefined;
    if (!connection || !fitting.includes(connection.kind)) throw wrong(`Choose one of: ${fitting.join(", ")}.`);
    return connection;
  };
  const needTimes = (kind: DynamicKind, settings: unknown, usual: number, longest: number) => {
    const facts = dynamicFacts(kind, settings);
    const most = facts.longest ?? 365 * 86_400;
    const problem = (field: string, text: string) =>
      new Refusal("invalid_request", text, { problems: [{ field: `body.${field}`, problem: text }] });
    if (longest > most) throw problem("longest", `${facts.title} allows ${most} seconds at most.`);
    if (usual > longest) throw problem("usual", "The usual time is longer than the longest.");
    if (longest < (facts.shortest ?? 0))
      throw problem("longest", `${facts.title} allows ${facts.shortest} seconds at least.`);
  };
  const taken = () => new Refusal("already_exists", "There is a dynamic secret with this name.");
  const sameName = (error: unknown): never => {
    throw isDuplicate(error) ? taken() : error;
  };
  /** Asked before a credential is made for nothing. The table has the last word. */
  const needName = async (ctx: Context, name: string) => {
    if ((await find(ctx, name)).length) throw taken();
  };
  /** Makes one and takes it away again, so whoever sets it up sees at once what is missing. */
  const tryOut = async (ctx: Context, from: Parameters<typeof issueLease>[1]) => {
    const { row } = await issueLease(ctx, { ...from, draft: true }, Math.min(300, from.longest)).catch(toRefusal);
    const next = await takeAway(services, ctx.tx, row);
    if (next.state === "ending")
      throw new Refusal("provider_failed", `A credential was made, but not taken away again. ${next.problem}`);
    if (next.state === "ended") await ctx.tx.delete(leases).where(eq(leases.id, row.id));
    else await ctx.tx.update(leases).set(next).where(eq(leases.id, row.id));
  };

  api.group("dynamic", contract.dynamic, {
    list: async (ctx) => ({
      items: (await find(ctx))
        .filter(({ row, environment }) => ctx.project.can("dynamic.read", { environment, path: row.path }))
        .map(show),
    }),
    get: async (ctx, { params }) => show(await one(ctx, params.dynamic, "dynamic.read")),
    create: async (ctx, { body }) => {
      const { name, kind, environment: slug, path } = body;
      const environment = await environmentOf(ctx, slug);
      ctx.project.need("dynamic.manage", { environment: slug, path });
      await needFolder(ctx.tx, environment.id, path);
      await needName(ctx, name);
      const connection = await needConnection(ctx, body.connection, kind);
      const type = dynamicKinds[kind].settings;
      const typed = readSettingsOf(type, body.settings) as DynamicSettings<DynamicKind>;
      const made = await Promise.resolve()
        .then(() => prepared(kind, typed))
        .catch(toRefusal);
      const { shown, hidden } = split(type, made?.settings ?? typed);
      const { longest: most = 86_400, shortest = 0 } = dynamicFacts(kind, shown);
      const longest = body.longest ?? Math.max(shortest, Math.min(86_400, most));
      const usual = body.usual ?? Math.min(3600, longest);
      needTimes(kind, shown, usual, longest);
      const id = Bun.randomUUIDv7();
      const connectionId = connection?.id ?? null;
      await patient(ctx.tx);
      await tryOut(ctx, { id, connectionId, kind, name, path, longest, environment: slug, settings: shown, hidden });
      await ctx.tx
        .insert(dynamicSecrets)
        .values({
          id,
          orgId: ctx.org.id,
          projectId: ctx.project.row.id,
          environmentId: environment.id,
          path,
          connectionId,
          kind,
          name,
          settings: shown,
          sealed: await sealHidden(services, ctx.tx, ctx.org.id, id, hidden),
          publicKey: made?.publicKey ?? null,
          usual,
          longest,
        })
        .catch(sameName);
      ctx.note({ target: name, kind, environment: slug, path, connection: connection?.name, settings: shown });
      return show((await find(ctx, id))[0]!);
    },
    update: async (ctx, { params, body }) => {
      const { row: old, environment } = await one(ctx, params.dynamic, "dynamic.manage");
      const kind = old.kind as DynamicKind;
      if (body.name && body.name !== old.name) await needName(ctx, body.name);
      const type = dynamicKinds[kind].settings;
      const { name = old.name, usual = old.usual, longest = old.longest } = body;
      const connection = await needConnection(ctx, body.connection ?? old.connectionId, kind);
      const connectionId = connection?.id ?? null;
      const before = await hiddenOf(services, ctx.tx, old);
      const full = body.settings
        ? readSettingsOf(type, keepHidden(type, old.settings, before, body.settings))
        : { ...old.settings, ...before };
      const made = body.settings && prepared(kind, full as never);
      const { shown, hidden } = split(type, made?.settings ?? full);
      needTimes(kind, shown, usual, longest);
      if (body.settings || connectionId !== old.connectionId) {
        await patient(ctx.tx);
        await tryOut(ctx, { ...old, connectionId, name, longest, environment, settings: shown, hidden });
      }
      await ctx.tx
        .update(dynamicSecrets)
        .set({
          name,
          usual,
          longest,
          connectionId,
          settings: shown,
          sealed: await sealHidden(services, ctx.tx, ctx.org.id, old.id, hidden),
          ...(made && { publicKey: made.publicKey }),
        })
        .where(eq(dynamicSecrets.id, old.id))
        .catch(sameName);
      ctx.note({ target: old.name, ...(name !== old.name && { name }), usual, longest });
      if (body.settings) ctx.note({ settings: shown });
      return show((await find(ctx, old.id))[0]!);
    },
    delete: async (ctx, { params }) => {
      const { row, active } = await one(ctx, params.dynamic, "dynamic.manage");
      // Its leases stay behind without it, and so they end.
      await ctx.tx.delete(dynamicSecrets).where(eq(dynamicSecrets.id, row.id));
      if (active) await services.jobs.send(ctx.tx, "leases.sweep", {});
      ctx.note({ target: row.name, leases: active });
      return done;
    },
    lease: async (ctx, { params, body }) => {
      const { row, environment } = await one(ctx, params.dynamic, "dynamic.lease");
      const seconds = body.seconds ?? row.usual;
      if (seconds > row.longest)
        throw new Refusal("invalid_request", `A lease of ${row.name} lasts ${row.longest} seconds at most.`, {
          problems: [{ field: "body.seconds", problem: `At most ${row.longest}.` }],
        });
      await patient(ctx.tx);
      const hidden = await hiddenOf(services, ctx.tx, row);
      const made = await issueLease(ctx, { ...row, environment, hidden }, seconds).catch(toRefusal);
      const open: readonly string[] = dynamicFacts(row.kind as DynamicKind, row.settings).open ?? [];
      ctx.note({ target: row.name, credential: made.row.name, until: made.row.expiresAt.toISOString() });
      return {
        ...showLease(made.row),
        fields: Object.fromEntries(
          Object.entries(made.fields).map(([name, value]) => [name, { value, secret: !open.includes(name) }]),
        ),
      };
    },
    leases: async (ctx, { query }) => {
      const rows = await ctx.tx
        .select()
        .from(leases)
        .where(
          and(
            eq(leases.projectId, ctx.project.row.id),
            query.dynamic ? sql`${query.dynamic} in (${leases.dynamicId}::text, ${leases.dynamicName})` : undefined,
            query.all ? undefined : inArray(leases.state, ["issuing", "active", "ending"]),
          ),
        )
        .orderBy(desc(leases.id))
        .limit(500);
      const may = ({ environment, path }: LeaseRow) => ctx.project.can("dynamic.read", { environment, path });
      return { items: rows.filter(may).map(showLease) };
    },
    renew: async (ctx, { params, body }) => {
      const row = await leaseOf(ctx, params.lease);
      if (row.state !== "active" || row.expiresAt <= new Date())
        throw new Refusal("conflict", "This lease has ended. Get a new one.");
      const [from] = row.dynamicId ? await find(ctx, row.dynamicId) : [];
      const facts = dynamicFacts(row.kind as DynamicKind, row.settings);
      if (!facts.renews) throw new Refusal("invalid_request", `${facts.title} does not let the end be moved.`);
      const wanted = new Date(Date.now() + (body.seconds ?? from?.row.usual ?? 3600) * 1000);
      const until = wanted > row.latest ? row.latest : wanted;
      if (until > row.expiresAt) {
        await patient(ctx.tx);
        await moveEnd(services, ctx.tx, row, until).catch(toRefusal);
      }
      const expiresAt = new Date(Math.max(until.getTime(), row.expiresAt.getTime()));
      const [now] = await ctx.tx.update(leases).set({ expiresAt }).where(eq(leases.id, row.id)).returning();
      await services.jobs.send(ctx.tx, "leases.end", { id: row.id }, { startAfter: expiresAt });
      ctx.note({ target: row.dynamicName, credential: row.name, until: expiresAt.toISOString() });
      return showLease(now!);
    },
    end: async (ctx, { params, body }) => {
      const row = await leaseOf(ctx, params.lease);
      ctx.note({ target: row.dynamicName, credential: row.name, holder: row.holderName });
      if (row.state === "ended") return showLease(row);
      const facts = dynamicFacts(row.kind as DynamicKind, row.settings);
      if (facts.ends === "itself")
        throw new Refusal("invalid_request", `${facts.title} cannot take it back. It works until its end.`);
      await patient(ctx.tx);
      let next = await takeAway(services, ctx.tx, row).catch((error) => {
        throw new Refusal("provider_failed", reasonOf(error));
      });
      if (next.state === "ending" && body.forget) {
        ctx.note({ forgotten: true, problem: next.problem });
        next = { state: "ended", endedAt: new Date(), sealed: null, nextTryAt: null, problem: next.problem };
      }
      const [now] = await ctx.tx.update(leases).set(next).where(eq(leases.id, row.id)).returning();
      return showLease(now!);
    },
    choices: async (ctx, { params, body }) => {
      const connection = await needConnection(ctx, params.connection, body.kind);
      await patient(ctx.tx);
      const items = await serviceOf(services, ctx.tx, connection!)
        .then((from) => dynamicChoices(body.kind, from, body.field, body.settings))
        .catch(toRefusal);
      return { items };
    },
  });
}
