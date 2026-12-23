import { type AnswerInput, contract, type RotationKind, rotationKinds } from "@hirz/contracts";
import { connections, environments, isDuplicate, rotationRuns, rotations, secrets } from "@hirz/db";
import { rotationChoices } from "@hirz/providers/services";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { refuse } from "../../core/access";
import type { Context } from "../../core/context";
import { done, notFound, Refusal } from "../../core/errors";
import { readSettingsOf } from "../../core/hidden";
import type { Api } from "../../core/server";
import { connectionFor, patient, serviceOf, toRefusal } from "../connections";
import { ask, needOpenPath, policyFor } from "../secrets/change";
import { environmentOf, needFolder } from "../secrets/places";
import { heldAmong, managed, nextTime, type RotationRow } from "./engine";

type Found = { row: RotationRow; environment: string; connection: { id: string; name: string } };
type Action = "rotations.read" | "rotations.manage";

export function rotationsModule(api: Api) {
  const { services } = api;
  const find = (ctx: Context, id?: string): Promise<Found[]> =>
    ctx.tx
      .select({
        row: rotations,
        environment: environments.slug,
        connection: { id: connections.id, name: connections.name },
      })
      .from(rotations)
      .innerJoin(environments, eq(environments.id, rotations.environmentId))
      .innerJoin(connections, eq(connections.id, rotations.connectionId))
      .where(
        and(
          eq(rotations.projectId, ctx.project.row.id),
          eq(rotations.removing, false),
          id === undefined ? undefined : sql`${rotations.id}::text = ${id}`,
        ),
      )
      .orderBy(asc(rotations.name));
  const show = ({ row, environment, connection }: Found): AnswerInput<typeof contract.rotations.get> => ({
    id: row.id,
    name: row.name,
    kind: row.kind as RotationKind,
    connection,
    environment,
    path: row.path,
    settings: row.settings,
    names: row.names,
    days: row.days,
    at: row.at,
    overlap: row.overlap,
    state: row.requestId ? "asked" : row.pausedAt && !row.step && !row.failures ? "paused" : row.state,
    request: row.requestId,
    problem: row.problem,
    gap: hasGap(row),
    count: row.count,
    rotatedAt: row.rotatedAt?.toISOString() ?? null,
    oldEndsAt: row.oldEndsAt?.toISOString() ?? null,
    nextAt: row.pausedAt ? null : (row.nextAt?.toISOString() ?? null),
    createdAt: row.createdAt.toISOString(),
  });
  const one = async (ctx: Context, id: string, action: Action): Promise<Found> => {
    const [found] = await find(ctx, id);
    const place = found && { environment: found.environment, path: found.row.path };
    if (!found || !(ctx.project.can("rotations.read", place) || ctx.project.can(action, place)))
      throw notFound("The rotation");
    if (!ctx.project.can(action, place)) refuse(action, place);
    // From here on nobody else changes it. A run that is busy writes its steps in between.
    await ctx.tx.select().from(rotations).where(eq(rotations.id, found.row.id)).for("update");
    return found;
  };
  const start = (ctx: Context, id: string) => services.jobs.send(ctx.tx, "rotations.run", { id });
  const fitting = async (ctx: Context, id: string, kind: RotationKind) => {
    const { title, connection: kinds } = rotationKinds[kind];
    const connection = await connectionFor(ctx, id);
    if (!(kinds as readonly string[]).includes(connection.kind))
      throw new Refusal("invalid_request", `${title} needs another connection.`, {
        problems: [{ field: "body.connection", problem: `Choose one of: ${kinds.join(", ")}.` }],
      });
    return connection;
  };
  const sameName = (error: unknown): never => {
    if (isDuplicate(error)) throw new Refusal("already_exists", "There is a rotation with this name.");
    throw error;
  };

  api.group("rotations", contract.rotations, {
    list: async (ctx) => ({
      items: (await find(ctx))
        .filter(({ row, environment }) => ctx.project.can("rotations.read", { environment, path: row.path }))
        .map(show),
    }),
    get: async (ctx, { params }) => show(await one(ctx, params.rotation, "rotations.read")),
    create: async (ctx, { body }) => {
      const { name, kind, environment: slug, path, days, at, overlap } = body;
      const environment = await environmentOf(ctx, slug);
      ctx.project.need("rotations.manage", { environment: slug, path });
      const folder = await needFolder(ctx.tx, environment.id, path);
      const connection = await fitting(ctx, body.connection, kind);
      const { settings: type, fields, title } = rotationKinds[kind];
      const settings = readSettingsOf(type, body.settings);
      const names = namesOf(title, fields, body.names);
      const taken = await heldAmong(ctx.tx, folder.id, Object.values(names));
      // It writes them from now on, so whoever sets it up has to be somebody who may.
      for (const secret of Object.values(names)) {
        const { tags = [] } = taken.find((one) => one.name === secret) ?? {};
        const place = { environment: slug, path, name: secret, tags };
        if (!ctx.project.can("secrets.write", place)) refuse("secrets.write", place);
      }
      const [row] = await ctx.tx
        .insert(rotations)
        .values({
          orgId: ctx.org.id,
          projectId: ctx.project.row.id,
          environmentId: environment.id,
          path,
          connectionId: connection.id,
          kind,
          name,
          settings,
          names,
          days,
          at,
          overlap,
          askedBy: ctx.actor.name,
        })
        .returning({ id: rotations.id })
        .catch(sameName);
      const policy = await policyFor(ctx, environment, [path]);
      if (policy) {
        const known = new Set(taken.map(({ name }) => name));
        const requestId = await ask(
          ctx,
          environment,
          policy,
          {
            message: `Rotation "${name}": ${title} at "${connection.name}", every ${days} days`,
            wishes: [],
            rotation: row!.id,
          },
          Object.values(names).map((name) => ({ path, name, kind: known.has(name) ? "update" : "create" })),
        );
        await ctx.tx.update(rotations).set({ requestId }).where(eq(rotations.id, row!.id));
      } else await start(ctx, row!.id);
      ctx.note({ target: name, kind, environment: slug, path, connection: connection.name, names, days, overlap });
      ctx.note({ replaces: taken.map(({ name }) => name) });
      return show((await find(ctx, row!.id))[0]!);
    },
    update: async (ctx, { params, body: { paused, connection: other, ...body } }) => {
      const { row, environment: slug } = await one(ctx, params.rotation, "rotations.manage");
      const connection = other ? await fitting(ctx, other, row.kind as RotationKind) : undefined;
      // Another server would write other values than those that somebody approved.
      if (connection) await needOpenPath(ctx, await environmentOf(ctx, slug), [row.path]);
      const next = { ...row, ...body };
      const planned = body.days !== undefined || body.at !== undefined;
      const late = paused === false && row.nextAt && row.nextAt < new Date();
      await ctx.tx
        .update(rotations)
        .set({
          ...body,
          ...(connection && { connectionId: connection.id, nextTryAt: null }),
          ...(paused !== undefined && { pausedAt: paused ? (row.pausedAt ?? new Date()) : null }),
          // Whoever turns it on again in the middle of the day does not expect it to happen at once.
          ...((planned || late) &&
            row.count > 0 && { nextAt: await nextTime(ctx.tx, late ? { ...next, days: 1 } : next) }),
        })
        .where(eq(rotations.id, row.id))
        .catch(sameName);
      if (connection && row.failures) await start(ctx, row.id);
      ctx.note({ target: row.name, ...body, paused, connection: connection?.name });
      return show((await find(ctx, row.id))[0]!);
    },
    rotate: async (ctx, { params, body: { cut } }) => {
      const { row } = await one(ctx, params.rotation, "rotations.manage");
      if (row.requestId)
        throw new Refusal("approval_needed", "This rotation begins once its request is approved.", {
          request: row.requestId,
        });
      if (row.oldEndsAt && row.oldEndsAt > new Date() && !cut)
        throw new Refusal(
          "conflict",
          "The credential before this one still works for whoever has not picked up the new one. Wait for its end, or end it now with `cut`.",
          { oldEndsAt: row.oldEndsAt.toISOString() },
        );
      await ctx.tx
        .update(rotations)
        .set({
          askedBy: ctx.actor.name,
          nextTryAt: null,
          ...(cut && { cut, ...(row.oldEndsAt && { oldEndsAt: new Date() }) }),
        })
        .where(eq(rotations.id, row.id));
      await start(ctx, row.id);
      ctx.note({ target: row.name, cut });
      return show((await find(ctx, row.id))[0]!);
    },
    runs: async (ctx, { params }) => {
      const { row } = await one(ctx, params.rotation, "rotations.read");
      const rows = await ctx.tx
        .select()
        .from(rotationRuns)
        .where(eq(rotationRuns.rotationId, row.id))
        .orderBy(desc(rotationRuns.id))
        .limit(200);
      return {
        items: rows.map(({ id, at, by, result, step, problem }) => ({
          id,
          at: at.toISOString(),
          by,
          result,
          step,
          problem,
        })),
      };
    },
    delete: async (ctx, { params }) => {
      const { row } = await one(ctx, params.rotation, "rotations.manage");
      await ctx.tx
        .update(secrets)
        .set({ managedBy: null })
        .where(eq(secrets.managedBy, managed(row.id)));
      // What was made and is in no secret still has to end at the other side.
      await ctx.tx
        .update(rotations)
        .set({ removing: true, askedBy: null, nextTryAt: null })
        .where(eq(rotations.id, row.id));
      await start(ctx, row.id);
      ctx.note({ target: row.name });
      return done;
    },
    choices: async (ctx, { params, body }) => {
      const connection = await fitting(ctx, params.connection, body.kind);
      await patient(ctx.tx);
      const items = await serviceOf(services, ctx.tx, connection)
        .then((from) => rotationChoices(body.kind, from, body.field, body.settings))
        .catch(toRefusal);
      return { items };
    },
  });
}
function namesOf(title: string, usual: Record<string, string>, chosen: Record<string, string>) {
  const odd = Object.keys(chosen).find((part) => !(part in usual));
  const problem = (part: string, text: string) =>
    new Refusal("invalid_request", text, { problems: [{ field: `body.names.${part}`, problem: text }] });
  if (odd) throw problem(odd, `${title} has no part called ${odd}. It has: ${Object.keys(usual).join(", ")}.`);
  const names = { ...usual, ...chosen };
  const all = Object.entries(names);
  const twice = all.find(([part, name]) => all.some(([other, same]) => other !== part && same === name));
  if (twice) throw problem(twice[0], `Two parts cannot both go into ${twice[1]}.`);
  return names;
}
/** One account that can only have one password: everybody who uses it has to pick up the new one at once. */
const hasGap = ({ kind, settings }: RotationRow) => {
  const { how, beside }: { how: string; beside?: boolean } = rotationKinds[kind as RotationKind];
  return how === "turns" && !beside && ((settings.accounts as string[] | undefined)?.length ?? 1) < 2;
};
