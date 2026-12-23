import { type AccountKind, AccountRules, type AnswerInput, accountKinds, contract, type Frame } from "@hirz/contracts";
import { hashToken, newToken } from "@hirz/crypto";
import {
  accountSessionParts,
  accountSessions,
  accountTemplates,
  environments,
  gateways,
  isDuplicate,
  logins,
  outer,
} from "@hirz/db";
import { and, asc, desc, eq, gt, lt, type SQL, sql } from "drizzle-orm";
import { refuse } from "../../core/access";
import type { Context } from "../../core/context";
import { done, notFound, Refusal } from "../../core/errors";
import { readSettingsOf } from "../../core/hidden";
import type { Api } from "../../core/server";
import { needSources } from "../agent-work/sources";
import { patient } from "../connections";
import { environmentOf } from "../secrets/places";
import { aboutSession, endSessions } from "./ends";
import { tryLogin } from "./health";
import { runner } from "./live";
import { changersOf, type Login, onlySecret, rulesOf, type SessionRow } from "./open";
import { searchRoutes } from "./searches";
import { unpack } from "./tape";
import { partPlace, visitsOf } from "./visits";

type Found = {
  row: Login;
  environment: string;
  template: typeof accountTemplates.$inferSelect;
  gateway: string | null;
};
type ShownAccount = AnswerInput<typeof contract.accounts.get>;
type ShownSession = AnswerInput<typeof contract.accountSessions.get>;
const iso = (date: Date | null) => date?.toISOString() ?? null;
const usualName = "Usual";

export function accountsModule(api: Api) {
  const { services } = api;
  const placeOf = ({ row, environment }: Pick<Found, "row" | "environment">) => ({
    ...{ environment, path: row.path, name: row.name },
  });
  const sameName = (error: unknown): never => {
    if (isDuplicate(error)) throw new Refusal("conflict", "This name is taken.");
    throw error;
  };

  // Templates -----------------------------------------------------------------
  const showTemplate = (row: typeof accountTemplates.$inferSelect, accounts: number) => ({
    ...{ id: row.id, name: row.name, ...rulesOf(row), accounts, createdAt: row.createdAt.toISOString() },
  });
  const used = sql<number>`(select count(*)::int from ${logins} l where l.template_id = ${outer(accountTemplates.id)})`;
  const templatesOf = (ctx: Context, only?: SQL) =>
    ctx.tx
      .select({ row: accountTemplates, used })
      .from(accountTemplates)
      .where(and(eq(accountTemplates.projectId, ctx.project.row.id), only))
      .orderBy(desc(accountTemplates.usual), asc(accountTemplates.name));
  const templateOf = async (ctx: Context, id: string) => {
    const [found] = await templatesOf(ctx, sql`${accountTemplates.id}::text = ${id}`).for("update", {
      of: accountTemplates,
    });
    if (!found) throw notFound("The template");
    return found;
  };
  /** Every project has one that nobody has to think about. */
  const usual = async (ctx: Context) => {
    const { orgId, id: projectId } = ctx.project.row;
    const made = { orgId, projectId, name: usualName, rules: AccountRules.parse({}), usual: true };
    await ctx.tx.insert(accountTemplates).values(made).onConflictDoNothing();
    const [found] = await templatesOf(ctx, eq(accountTemplates.usual, true));
    if (!found) throw new Refusal("conflict", `Another template is called ${usualName}. Give it another name first.`);
    return found.row;
  };
  api.group("accountTemplates", contract.accountTemplates, {
    list: async (ctx) => {
      if (ctx.project.can("sessions.manage")) await usual(ctx);
      return { items: (await templatesOf(ctx)).map(({ row, used }) => showTemplate(row, used)) };
    },
    create: async (ctx, { body: { name, ...rules } }) => {
      const { orgId, id: projectId } = ctx.project.row;
      const [row] = await ctx.tx
        .insert(accountTemplates)
        .values({ orgId, projectId, name, rules })
        .returning()
        .catch(sameName);
      ctx.note({ target: name, ...rules });
      return showTemplate(row!, 0);
    },
    update: async (ctx, { params, body: { name, ...rules } }) => {
      const { row, used } = await templateOf(ctx, params.template);
      const [next] = await ctx.tx
        .update(accountTemplates)
        .set({ ...(name && { name }), rules: { ...rulesOf(row), ...rules } })
        .where(eq(accountTemplates.id, row.id))
        .returning()
        .catch(sameName);
      ctx.note({ target: row.name, name, ...rules });
      return showTemplate(next!, used);
    },
    delete: async (ctx, { params }) => {
      const { row, used } = await templateOf(ctx, params.template);
      if (row.usual) throw new Refusal("protected", "This one is for accounts that have no other. Change it instead.");
      if (used) throw new Refusal("conflict", "Accounts use this template. Give them another one first.");
      await ctx.tx.delete(accountTemplates).where(eq(accountTemplates.id, row.id));
      ctx.note({ target: row.name });
      return done;
    },
  });

  searchRoutes(api);

  // Accounts ------------------------------------------------------------------
  const find = (ctx: Context, only?: SQL): Promise<Found[]> =>
    ctx.tx
      .select({ row: logins, environment: environments.slug, template: accountTemplates, gateway: gateways.name })
      .from(logins)
      .innerJoin(environments, eq(environments.id, logins.environmentId))
      .innerJoin(accountTemplates, eq(accountTemplates.id, logins.templateId))
      .leftJoin(gateways, eq(gateways.id, logins.gatewayId))
      .where(and(eq(logins.projectId, ctx.project.row.id), only))
      .orderBy(asc(logins.name));
  const knows = (ctx: Context, found: Pick<Found, "row" | "environment">) =>
    (["sessions.start", "sessions.manage", "sessions.read"] as const).some((one) =>
      ctx.project.can(one, placeOf(found)),
    );
  /** Whoever sees the names at a place sees that an account is there, and can ask for access. */
  const visible = (ctx: Context, found: Pick<Found, "row" | "environment">) =>
    knows(ctx, found) || ctx.project.can("secrets.list", placeOf(found));
  const one = async (ctx: Context, id: string, manage = false): Promise<Found> => {
    const [found] = await find(ctx, sql`(${logins.id}::text = ${id} or ${logins.name} = ${id})`);
    if (!found || !visible(ctx, found)) throw notFound("The account");
    if (manage) ctx.project.need("sessions.manage", placeOf(found));
    return found;
  };
  const show = async (ctx: Context, found: Found): Promise<ShownAccount> => {
    const { row, environment, template, gateway } = found;
    const { can } = ctx.project;
    const place = placeOf(found);
    const changers = await changersOf(ctx, onlySecret(row.settings));
    const dates = changers.rotations.flatMap(({ rotatedAt }) => rotatedAt ?? []);
    const changedAt = dates.length ? new Date(Math.min(...dates.map((date) => date.getTime()))) : null;
    const [now] = await ctx.tx
      .select({
        running: sql<number>`count(*) filter (where state = 'active')::int`,
        // Whoever saw it since it was last changed can still use it.
        exposed: sql<number>`count(distinct holder_id) filter (where shown and credential <> 'changed'
          and started_at > ${changedAt ?? new Date(0)})::int`,
      })
      .from(accountSessions)
      .where(eq(accountSessions.accountId, row.id));
    const { username } = row.settings as { username?: unknown };
    const known = knows(ctx, found);
    return {
      ...{ id: row.id, name: row.name, description: row.description, kind: row.kind as AccountKind },
      ...{ environment, path: row.path, settings: known ? row.settings : {} },
      gateway: row.gatewayId ? { id: row.gatewayId, name: gateway ?? "" } : null,
      template: { id: template.id, name: template.name, ...rulesOf(template) },
      user: known && typeof username === "string" ? username : null,
      mayStart: can("sessions.start", place),
      mayManage: can("sessions.manage", place),
      ...{ running: now?.running ?? 0, exposed: now?.exposed ?? 0 },
      health: row.works === null ? "unknown" : row.works ? "works" : "broken",
      problem: known ? row.problem : null,
      checkedAt: iso(row.checkedAt),
      changes: changers.leases ? "lease" : changers.rotations.length ? "rotation" : "nothing",
      changedAt: iso(changedAt),
      usedAt: iso(row.usedAt),
      createdAt: row.createdAt.toISOString(),
    };
  };
  const readKind = (kind: AccountKind, value: Record<string, unknown>) => {
    const settings = readSettingsOf(accountKinds[kind].settings, value) as Record<string, unknown>;
    if (kind === "ssh" && !settings.password && !settings.privateKey)
      throw new Refusal("invalid_request", "SSH needs a private key or a password.", {
        problems: [{ field: "settings.privateKey", problem: "Choose a private key or a password." }],
      });
    return settings;
  };
  const gatewayFor = async (ctx: Context, id: string | null) => {
    if (!id) return null;
    const [row] = await ctx.tx.select({ id: gateways.id }).from(gateways).where(sql`${gateways.id}::text = ${id}`);
    if (!row) throw notFound("The gateway");
    return row.id;
  };
  const mustWork = (result: Awaited<ReturnType<typeof tryLogin>>) => {
    if (!result.works) throw new Refusal("provider_failed", `One cannot sign in with this: ${result.problem}`);
    return result;
  };
  /** A rule that the credential has to change is worth nothing where nobody can change it. */
  const needChanger = async (ctx: Context, rules: ReturnType<typeof rulesOf>, settings: Record<string, unknown>) => {
    if (rules.change !== "after" && !rules.show) return;
    const { leases, rotations, unmanaged } = await changersOf(ctx, onlySecret(settings));
    if ((leases || rotations.length) && !unmanaged) return;
    throw new Refusal(
      "invalid_request",
      "These rules change the credential after a session, and nothing changes this one. Take a secret that a rotation makes, or a dynamic secret.",
      { problems: [{ field: "body.template", problem: "Nothing changes the credential of this account." }] },
    );
  };

  api.group("accounts", contract.accounts, {
    list: async (ctx) => {
      const rows = (await find(ctx)).filter((found) => visible(ctx, found));
      const items: ShownAccount[] = [];
      for (const found of rows) items.push(await show(ctx, found));
      return { items };
    },
    get: async (ctx, { params }) => show(ctx, await one(ctx, params.account)),
    create: async (ctx, { body }) => {
      const environment = await environmentOf(ctx, body.environment);
      ctx.project.need("sessions.manage", { environment: environment.slug, path: body.path, name: body.name });
      const settings = readKind(body.kind, body.settings);
      const reads = await needSources(ctx, settings);
      const template = body.template ? (await templateOf(ctx, body.template)).row : await usual(ctx);
      await needChanger(ctx, rulesOf(template), settings);
      const { orgId, id: projectId } = ctx.project.row;
      const [row] = await ctx.tx
        .insert(logins)
        .values({
          ...{ orgId, projectId, environmentId: environment.id, path: body.path, name: body.name },
          ...{ description: body.description, kind: body.kind, settings, reads, templateId: template.id },
          gatewayId: await gatewayFor(ctx, body.gateway),
        })
        .returning()
        .catch(sameName);
      await ctx.tx
        .update(logins)
        .set(mustWork(await tryLogin(ctx, row!)))
        .where(eq(logins.id, row!.id));
      ctx.note({ target: body.name, kind: body.kind, settings, environment: environment.slug, path: body.path });
      return show(ctx, await one(ctx, row!.id));
    },
    update: async (ctx, { params, body }) => {
      const before = await one(ctx, params.account, true);
      const { row } = before;
      const settings = body.settings ? readKind(row.kind as AccountKind, body.settings) : row.settings;
      // Another address is another place for the credential to go to, so all of this is asked again.
      const moved = !!body.settings || body.gateway !== undefined;
      const reads = moved ? await needSources(ctx, settings) : row.reads;
      const template = body.template ? (await templateOf(ctx, body.template)).row : before.template;
      await needChanger(ctx, rulesOf(template), settings);
      if (body.name) ctx.project.need("sessions.manage", { ...placeOf(before), name: body.name });
      const [next] = await ctx.tx
        .update(logins)
        .set({
          ...{ settings, reads, templateId: template.id },
          ...(body.name && { name: body.name }),
          ...(body.description !== undefined && { description: body.description }),
          ...(body.gateway !== undefined && { gatewayId: await gatewayFor(ctx, body.gateway) }),
        })
        .where(eq(logins.id, row.id))
        .returning()
        .catch(sameName);
      if (moved) {
        await ctx.tx
          .update(logins)
          .set(mustWork(await tryLogin(ctx, next!)))
          .where(eq(logins.id, row.id));
        await endSessions(ctx, eq(accountSessions.accountId, row.id), "changed", ctx.actor.name);
      }
      ctx.note({ target: row.name, ...body });
      return show(ctx, await one(ctx, row.id));
    },
    check: async (ctx, { params }) => {
      const { row } = await one(ctx, params.account, true);
      await ctx.tx
        .update(logins)
        .set(await tryLogin(ctx, row))
        .where(eq(logins.id, row.id));
      ctx.note({ target: row.name });
      return show(ctx, await one(ctx, row.id));
    },
    delete: async (ctx, { params }) => {
      const { row } = await one(ctx, params.account, true);
      await endSessions(ctx, eq(accountSessions.accountId, row.id), "changed", ctx.actor.name);
      await ctx.tx.delete(logins).where(eq(logins.id, row.id));
      ctx.note({ target: row.name });
      return done;
    },
  });

  // Sessions ------------------------------------------------------------------
  const started = ({ actor }: Context, { holderKind, holderId }: SessionRow) =>
    holderKind === actor.kind && holderId === actor.id;
  /** A person also looks after what their agents started. An agent knows only its own. */
  const isMine = (ctx: Context, row: SessionRow) =>
    started(ctx, row) ||
    (ctx.actor.kind !== "agent" &&
      row.principalKind === ctx.actor.principal.kind &&
      row.principalId === ctx.actor.principal.id);
  const spot = (row: SessionRow) => ({ environment: row.environment, path: row.path, name: row.accountName });
  const showSession = (ctx: Context, row: SessionRow): ShownSession => ({
    ...{ id: row.id, environment: row.environment, path: row.path, reason: row.reason, state: row.state },
    account: {
      ...{ id: row.accountId, name: row.accountName, kind: row.kind as AccountKind },
      title: accountKinds[row.kind as AccountKind].title,
    },
    who: { kind: row.holderKind, id: row.holderId, name: row.holderName },
    mine: isMine(ctx, row),
    ...{ shown: row.shown, streams: row.streams, bytes: row.bytes, commands: row.commands, refused: row.refused },
    ...{ startedAt: row.startedAt.toISOString(), endsAt: row.endsAt.toISOString(), endedAt: iso(row.endedAt) },
    ended: row.endedWhy ? { why: row.endedWhy as never, by: row.endedBy } : null,
    ...{ credential: row.credential, keepUntil: iso(row.keepUntil), recorded: row.recorded },
  });
  const sessionOf = async (ctx: Context, id: string, why: "look" | "use" | "end"): Promise<SessionRow> => {
    const [row] = await ctx.tx
      .select()
      .from(accountSessions)
      .where(and(eq(accountSessions.projectId, ctx.project.row.id), sql`${accountSessions.id}::text = ${id}`));
    const { can } = ctx.project;
    const mine = !!row && isMine(ctx, row);
    if (!row || !(mine || can("sessions.read", spot(row)) || can("sessions.manage", spot(row))))
      throw notFound("The session");
    if (why === "use" && !started(ctx, row))
      throw new Refusal("not_allowed", "Only whoever started a session can use it.");
    if (why === "end" && !mine && !can("sessions.manage", spot(row))) refuse("sessions.manage", spot(row));
    if (why !== "look" && row.state === "ended") throw new Refusal("conflict", "This session has ended.");
    return row;
  };

  api.group("accountSessions", contract.accountSessions, {
    list: async (ctx, { query: { limit: most, after, state, account, search } }) => {
      const like = search && `%${search.replace(/[\\%_]/g, "\\$&")}%`;
      const { principal } = ctx.actor;
      const all = ctx.project.can("sessions.read") || ctx.project.can("sessions.manage");
      const mine = and(
        eq(accountSessions.principalKind, principal.kind),
        eq(accountSessions.principalId, principal.id),
      );
      const items: SessionRow[] = [];
      // Rights are about places, so what one page brings may have to be looked at again.
      for (let from = after; items.length <= most; ) {
        const rows = await ctx.tx
          .select()
          .from(accountSessions)
          .where(
            and(
              eq(accountSessions.projectId, ctx.project.row.id),
              all ? undefined : mine,
              state === "all" ? undefined : eq(accountSessions.state, state),
              account ? eq(accountSessions.accountId, account) : undefined,
              like
                ? sql`(${accountSessions.accountName} ilike ${like} or ${accountSessions.holderName} ilike ${like} or ${accountSessions.reason} ilike ${like})`
                : undefined,
              from ? lt(accountSessions.id, from) : undefined,
            ),
          )
          .orderBy(desc(accountSessions.id))
          .limit(200);
        const { can } = ctx.project;
        items.push(
          ...rows.filter(
            (row) => isMine(ctx, row) || can("sessions.read", spot(row)) || can("sessions.manage", spot(row)),
          ),
        );
        if (rows.length < 200) break;
        from = rows.at(-1)!.id;
      }
      return {
        items: items.slice(0, most).map((row) => showSession(ctx, row)),
        next: items.length > most ? items[most - 1]!.id : null,
      };
    },
    get: async (ctx, { params }) => showSession(ctx, await sessionOf(ctx, params.session, "look")),
    start: async (ctx, { params, body }) => {
      const found = await one(ctx, params.account);
      const { row, environment, template } = found;
      ctx.project.need("sessions.start", placeOf(found));
      const rules = rulesOf(template);
      const { actor } = ctx;
      if (actor.kind === "agent" && !rules.agents)
        throw new Refusal("not_allowed", `Agents may not use ${row.name}. Its template says so.`);
      if (rules.needsReason && !body.reason)
        throw new Refusal("invalid_request", "Say why you need it.", {
          problems: [{ field: "body.reason", problem: "Say why you need it." }],
        });
      // Two at the same moment must not both read an old template or a credential that is about to go.
      await ctx.tx.select({ id: logins.id }).from(logins).where(eq(logins.id, row.id)).for("share");
      const token = newToken("hzv");
      const { orgId, id: projectId } = ctx.project.row;
      const [made] = await ctx.tx
        .insert(accountSessions)
        .values({
          ...{
            orgId,
            projectId,
            accountId: row.id,
            accountName: row.name,
            kind: row.kind,
            environment,
            path: row.path,
          },
          ...{ principalKind: actor.principal.kind, principalId: actor.principal.id },
          ...{ holderKind: actor.kind, holderId: actor.id, holderName: actor.name, tokenId: actor.tokenId ?? null },
          ...{ reason: body.reason || null, tokenHash: hashToken(token), rules },
          endsAt: sql`now() + ${rules.minutes} * interval '1 minute'`,
        })
        .returning();
      await ctx.tx.update(logins).set({ usedAt: new Date() }).where(eq(logins.id, row.id));
      ctx.note({ target: row.name, session: made!.id, reason: body.reason });
      ctx.emit("session.started", { ...aboutSession(made!), reason: body.reason || null });
      return { session: showSession(ctx, made!), token };
    },
    run: async (ctx, { params, body: { command } }) => {
      const row = await sessionOf(ctx, params.session, "use");
      ctx.note({ target: row.accountName, session: row.id });
      const [login] = await ctx.tx.select().from(logins).where(eq(logins.id, row.accountId!));
      if (!login) throw notFound("The account");
      await patient(ctx.tx);
      const { ip, client } = ctx.request;
      const visit = await visitsOf(services).visit(row, login, { ip, client });
      const free = visit.hold(() => undefined);
      const mine = await runner(visit);
      const stop = visit.hold(mine.close);
      try {
        const answer = await mine.run(command);
        if ("output" in answer) return { ...answer, ...cut(answer.output, answer.more) };
        const lines = answer.tables.flatMap(({ columns, rows, changed }) => [
          ...(columns.length ? [columns.join("\t")] : []),
          ...rows.map((cells) => cells.map((cell) => cell ?? "NULL").join("\t")),
          ...(changed === null ? [] : [`${changed} rows changed`]),
        ]);
        return {
          ...cut(
            lines.join("\n"),
            answer.tables.some(({ more }) => more),
          ),
          code: null,
        };
      } finally {
        stop();
        free();
        mine.close();
        await visit.tape.flush();
      }
    },
    end: async (ctx, { params }) => {
      const row = await sessionOf(ctx, params.session, "end");
      const why = isMine(ctx, row) ? "closed" : "stopped";
      const [ended] = await endSessions(ctx, eq(accountSessions.id, row.id), why, ctx.actor.name);
      ctx.note({ target: row.accountName, session: row.id, holder: row.holderName });
      return showSession(ctx, await sessionOf(ctx, (ended ?? row).id, "look"));
    },
    credential: async (ctx, { params }) => {
      const row = await sessionOf(ctx, params.session, "use");
      if (!rulesOf(row).show) throw new Refusal("not_allowed", "Nobody gets to see the credential of this account.");
      const [login] = await ctx.tx.select().from(logins).where(eq(logins.id, row.accountId!));
      await needChanger(ctx, rulesOf(row), login!.settings);
      const { ip, client } = ctx.request;
      const visit = await visitsOf(services).visit(row, login!, { ip, client });
      // Written down before anybody sees it, because an answer may be lost on the way and still be read.
      await services.system.update(accountSessions).set({ shown: true }).where(eq(accountSessions.id, row.id));
      const { fields } = await visit.open();
      ctx.note({ target: row.accountName, session: row.id, fields: Object.keys(fields) });
      return { fields };
    },
    recording: async (ctx, { params, query: { after, live } }) => {
      const row = await sessionOf(ctx, params.session, "look");
      ctx.note({ target: row.accountName, session: row.id, holder: row.holderName, live });
      if (!row.recorded) throw new Refusal("not_found", "The recording was kept until its time was over.");
      const parts = await ctx.tx
        .select()
        .from(accountSessionParts)
        .where(and(eq(accountSessionParts.sessionId, row.id), gt(accountSessionParts.number, after)))
        .orderBy(asc(accountSessionParts.number))
        .limit(60);
      const frames: Frame[] = [];
      let last = after;
      let size = 0;
      for (const { number, sealed } of parts) {
        // One that is missing or changed is not left out quietly.
        if (number !== last + 1) throw new Refusal("failed", "A part of this recording is missing.");
        const packed = (await ctx.project.keys(sealed)).open(sealed, partPlace(row.id, number));
        for (const { data, ...frame } of unpack(packed)) {
          size += data.length;
          frames.push({ ...frame, data: data.toString("base64") });
        }
        last = number;
        if (size > 4_000_000) break;
      }
      const all = last >= row.parts;
      if (!all && !parts.length) throw new Refusal("failed", "A part of this recording is missing.");
      // The last words of a session arrive a moment after its end.
      const settled = row.endedAt !== null && Date.now() - row.endedAt.getTime() > 3000;
      return { frames, last, over: all && settled };
    },
  });
}
const longest = 100_000;
const cut = (text: string, more: boolean) => ({ output: text.slice(0, longest), more: more || text.length > longest });
