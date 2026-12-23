import { type SyncFacts, type SyncKind, showsOf, syncKinds } from "@hirz/contracts";
import { fingerprint, sha256 } from "@hirz/crypto";
import {
  connections,
  environments,
  inOrganization,
  type SyncState,
  syncItems,
  syncRuns,
  syncs,
  type Transaction,
} from "@hirz/db";
import { type Change, ProviderError, type SyncPlace, type There } from "@hirz/providers";
import { syncPlace } from "@hirz/providers/services";
import { and, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { asSystem } from "../../core/as-system";
import type { Context, Services } from "../../core/context";
import { notFound, Refusal } from "../../core/errors";
import { connectionFor, reasonOf, serviceOf } from "../connections";
import { adminsOf, inform } from "../notices";
import type { Environment } from "../secrets/places";
import { Reader } from "../secrets/read";
import { comparePlaces, type Known, type Planned, type Wanted } from "./plan";

export type SyncRow = typeof syncs.$inferSelect;
/** Something a person has to fix before the sync can go on. */
class Blocked extends Error {
  constructor(
    message: string,
    readonly keys: string[] = [],
    readonly state: SyncState = "blocked",
  ) {
    super(message);
  }
}

export async function environmentFor(tx: Transaction, row: SyncRow): Promise<Environment> {
  const [environment] = await tx.select().from(environments).where(eq(environments.id, row.environmentId));
  if (!environment) throw notFound("The environment");
  return environment;
}

const placeName = (place: { environment?: string; path?: string } = {}) => `${place.environment}${place.path}`;
/**
 * What should be over there, with imports and references filled in. Without
 * `allowed` it counts who asks: they have to be allowed to read every value.
 * With it, only values from those folders are taken.
 */
export async function gather(ctx: Context, row: SyncRow, environment: Environment, allowed?: string[]) {
  const reads = new Set<string>();
  const own = placeName({ environment: environment.slug, path: row.path });
  const { project } = ctx;
  const looking: Context = {
    ...ctx,
    project: {
      ...project,
      can(action, place) {
        const from = placeName(place);
        reads.add(from);
        if (!allowed) return project.can(action, place) || refuseRead(from);
        if (from !== own && !allowed.includes(from))
          throw new Blocked(
            `It would now also send values from ${from}. Look at the plan and accept it again.`,
            [],
            "asks",
          );
        return true;
      },
    },
  };
  const refuseRead = (from: string): never => {
    throw new Refusal("not_allowed", `You may not read ${from}, so you cannot send it to another service.`);
  };
  const reader = new Reader(looking, { personal: false, check: true });
  const rows = await reader.folder(environment, row.path);
  const { fingerprintKey } = await project.keys();
  const facts = factsOf(row.kind);
  const { capitals, dashes, noEmpty, bytes = 1_000_000 } = facts;
  const takes = facts.takes?.(row.target);
  const wanted: Wanted = new Map();
  const wrong = { name: [] as string[], twice: [] as string[], empty: [] as string[], long: [] as string[] };
  for (const secret of rows.values()) {
    if (takes && !Object.hasOwn(takes, secret.name)) continue;
    const value = await reader.value(secret);
    let key = takes?.[secret.name] ?? `${row.options.prefix}${secret.name}${row.options.suffix}`;
    if (capitals) key = key.toUpperCase();
    if (dashes) key = key.replaceAll("_", "-");
    if (!facts.names.test(key)) wrong.name.push(secret.name);
    else if (wanted.has(key)) wrong.twice.push(secret.name);
    else if (noEmpty && !value) wrong.empty.push(secret.name);
    else if (Buffer.byteLength(value) > bytes) wrong.long.push(secret.name);
    wanted.set(key, { name: secret.name, value, print: fingerprint(fingerprintKey, value) });
  }
  const { title } = facts;
  if (wrong.name.length) throw new Blocked(`${title} does not take these names.`, wrong.name);
  if (wrong.twice.length) throw new Blocked(`${title} would see these names twice.`, wrong.twice);
  if (wrong.empty.length) throw new Blocked(`${title} does not take empty values.`, wrong.empty);
  if (wrong.long.length) throw new Blocked(`These values are too long for ${title}.`, wrong.long);
  return { wanted, reads: [...reads], printOf: (value: string) => fingerprint(fingerprintKey, value) };
}

export const knownOf = async (tx: Transaction, id: string): Promise<Known> =>
  new Map((await tx.select().from(syncItems).where(eq(syncItems.syncId, id))).map((item) => [item.key, item]));

/** Names that another sync keeps in the same place. Two syncs that both write one name never come to rest. */
async function needAlone(tx: Transaction, row: SyncRow, wanted: Wanted) {
  if (!wanted.size) return;
  const taken = await tx
    .select({ key: syncItems.key, name: syncs.name })
    .from(syncItems)
    .innerJoin(syncs, eq(syncs.id, syncItems.syncId))
    .where(
      and(
        eq(syncs.orgId, row.orgId),
        eq(syncs.place, row.place),
        sql`${syncs.id} <> ${row.id}`,
        inArray(syncItems.key, [...wanted.keys()]),
      ),
    );
  if (taken[0])
    throw new Blocked(
      `The sync "${taken[0].name}" writes these names to the same place.`,
      taken.map(({ key }) => key),
    );
}
export async function openPlace(services: Services, tx: Transaction, row: SyncRow): Promise<SyncPlace> {
  const [connection] = await tx.select().from(connections).where(eq(connections.id, row.connectionId));
  if (!connection) throw notFound("The connection");
  if (connection.projects && !connection.projects.includes(row.projectId))
    throw new Refusal("not_allowed", "The connection may not be used by this project any more.");
  const kind = row.kind as SyncKind;
  return syncPlace(kind, await serviceOf(services, tx, connection), syncKinds[kind].target.parse(row.target) as never);
}
export const factsOf = (kind: string): SyncFacts => syncKinds[kind as SyncKind];
const interest = (wanted: Wanted, known: Known) => new Set([...wanted.keys(), ...known.keys()]);

/** Two people who look at the same plan see the same name for it. Any change makes another one. */
const planId = (row: SyncRow, changes: Planned[], wanted: Wanted) =>
  sha256(
    JSON.stringify([
      row.id,
      row.connectionId,
      row.place,
      row.options,
      changes.filter((c) => c.change !== "foreign").map((c) => [c.key, c.change]),
      [...wanted].map(([key, { print }]) => [key, print.toString("hex")]).sort(),
    ]),
  );
export const countOf = (changes: Planned[]) => {
  const counts = { create: 0, update: 0, delete: 0, same: 0, foreign: 0 };
  for (const { change } of changes) counts[change]++;
  return counts;
};

/** The service, or another tool, already uses one of the names. */
function needFree(title: string, wanted: Wanted, there: There[]) {
  const fixed = there.filter((one) => one.fixed && wanted.has(one.key)).map(({ key }) => key);
  if (fixed.length) throw new Blocked(`${title} manages these names itself.`, fixed);
}

/** The plan that a person sees, made with their own rights. */
export async function planFor(ctx: Context, row: SyncRow) {
  const environment = await environmentFor(ctx.tx, row);
  try {
    const { wanted, reads, printOf } = await gather(ctx, row, environment);
    await needAlone(ctx.tx, row, wanted);
    await connectionFor(ctx, row.connectionId);
    const known = await knownOf(ctx.tx, row.id);
    const place = await openPlace(ctx.services, ctx.tx, row);
    const there = await place.read(interest(wanted, known));
    const facts = factsOf(row.kind);
    needFree(facts.title, wanted, there);
    const changes = comparePlaces({ wanted, there, known, options: row.options, printOf });
    return {
      id: planId(row, changes, wanted),
      changes,
      counts: countOf(changes),
      shows: showsOf(facts, row.target),
      reads,
    };
  } catch (error) {
    if (error instanceof Blocked) throw new Refusal("invalid_request", error.message, { names: error.keys });
    throw error;
  }
}

const rest = (seconds: number) => new Promise((done) => setTimeout(done, seconds * 1000));
/** The hold is renewed by nobody, so it is longer than the longest run. */
const hold = { busyUntil: sql`now() + interval '11 minutes'` };

type Outcome = {
  state: SyncState;
  problem?: string | null;
  keys?: string[];
  wait?: number | null;
  created: string[];
  updated: string[];
  deleted: string[];
  repaired: string[];
  /** The other side was looked at. */
  looked?: boolean;
};
const nothing = () => ({ created: [], updated: [], deleted: [], repaired: [] });
const looked = true;

/** Which of the ends a failure is. Each one asks for something else from whoever looks. */
function stateOf(error: unknown): { state: SyncState; problem: string; wait: number | null } {
  if (error instanceof Blocked) return { state: error.state, problem: error.message, wait: null };
  const problem = reasonOf(error);
  if (error instanceof ProviderError) {
    if (error.limited) return { state: "limited", problem, wait: Math.min(3600, error.wait ?? 60) };
    if (error.denied) return { state: "refused", problem, wait: 3600 };
    if (error.unknown) return { state: "unknown", problem, wait: 0 };
    if (error.mayPass) return { state: "down", problem, wait: 0 };
  }
  return { state: "blocked", problem, wait: 3600 };
}

/** One run: read both sides, change what differs, and read the other side again. */
async function runOnce(services: Services, row: SyncRow, checking: boolean): Promise<Outcome | undefined> {
  const facts = factsOf(row.kind);
  const where = { orgId: row.orgId, projectId: row.projectId };
  const who = { id: row.id, name: `Sync: ${row.name}` };
  const both = await asSystem(services, where, who, async (ctx) => {
    const environment = await environmentFor(ctx.tx, row);
    const { wanted, printOf } = await gather(ctx, row, environment, row.reads);
    if (!row.removing) await needAlone(ctx.tx, row, wanted);
    const known = await knownOf(ctx.tx, row.id);
    return { wanted, known, printOf, place: await openPlace(services, ctx.tx, row) };
  });
  if (!both) return;
  const { known, printOf, place } = both;
  const wanted: Wanted = row.removing ? new Map() : both.wanted;
  const untouched =
    wanted.size === known.size && [...wanted].every(([key, { print }]) => known.get(key)?.print.equals(print));
  // Only something else in the folder changed, so there is no need to ask the other service.
  if (untouched && !checking && !row.everything && !row.plan) return { state: "in-step", ...nothing() };

  const names = interest(wanted, known);
  const before = await place.read(names);
  const deletes = facts.stays ? "never" : row.removing ? "ours" : row.options.deletes;
  const options = { ...row.options, deletes };
  const { everything } = row;
  const plan = comparePlaces({ wanted, there: before, known, options, printOf, everything });
  if (row.plan && row.plan !== planId(row, plan, wanted))
    throw new Blocked("Something changed since the plan was accepted. Look at it again.", [], "asks");
  needFree(facts.title, wanted, before);
  const deletions = plan.filter((c) => c.change === "delete");
  if (!wanted.size && deletions.length && !row.plan && !row.removing)
    throw new Blocked(
      "The folder is empty now, so everything over there would be deleted. Accept the plan if that is right.",
      deletions.map((c) => c.key),
      "asks",
    );
  const byHand = plan.filter((c) => known.has(c.key) && ["changed-there", "missing-there"].includes(c.reason));
  const held = new Set(row.options.repair ? [] : byHand.map((c) => c.key));
  const was = new Map(before.map((one) => [one.key, one]));
  const changes = plan.flatMap((c): Change[] => {
    if (held.has(c.key)) return [];
    if (c.change === "delete") return [{ kind: "delete", key: c.key, was: was.get(c.key)! }];
    if (c.change !== "create" && c.change !== "update") return [];
    return [{ kind: "write", key: c.key, value: wanted.get(c.key)!.value, was: was.get(c.key) }];
  });

  const confirmed = new Set<string>();
  let failure: unknown;
  if (changes.length)
    try {
      await place.apply(changes, (key) => void confirmed.add(key));
    } catch (error) {
      failure = error;
    }

  // What is there now decides, not what the service said: an answer can be lost after the work was done.
  let after = new Map(was);
  let wrong: string[] = [];
  const isThere = (change: Change, now: There | undefined) => {
    if (change.kind === "delete") return !now;
    if (!now) return false;
    if (now.value !== undefined) return now.value === change.value;
    const moved = !change.was || (!!now.mark && now.mark !== change.was.mark);
    return confirmed.has(change.key) || moved;
  };
  for (let round = 0; changes.length && round < 4; round++) {
    if (round) await rest(round);
    try {
      after = new Map((await place.read(names)).map((one) => [one.key, one]));
    } catch (error) {
      failure ??= error;
      break;
    }
    wrong = changes.filter((change) => !isThere(change, after.get(change.key))).map(({ key }) => key);
    // Some services show a change only after a moment. Without a confirmation there is nothing to wait for.
    if (!wrong.some((key) => confirmed.has(key))) break;
  }
  const missing = new Set(wrong);
  const right = changes.filter(({ key }) => !missing.has(key) && (after.has(key) || !failure || confirmed.has(key)));
  await remember(services, row, { wanted, after, known, held, missing });

  const keysOf = (kind: Planned["change"]) =>
    plan.filter((c) => c.change === kind && right.some(({ key }) => key === c.key)).map(({ key }) => key);
  const result = {
    created: keysOf("create"),
    updated: keysOf("update"),
    deleted: keysOf("delete"),
    repaired: byHand.map((c) => c.key).filter((key) => right.some((change) => change.key === key)),
  };
  if (failure && missing.size) {
    const { key } = failure as { key?: string };
    return { ...stateOf(failure), keys: key ? [key] : [...missing].slice(0, 50), ...result, looked };
  }
  if (failure && !right.length) return { ...stateOf(failure), ...result, looked };
  if (missing.size)
    return {
      state: "blocked",
      problem: `${facts.title} took these values and then showed others.`,
      keys: [...missing],
      wait: 3600,
      ...result,
      looked,
    };
  if (held.size)
    return {
      state: "changed-there",
      problem: `Changed by hand at ${facts.title}.`,
      keys: [...held],
      ...result,
      looked,
    };
  return { state: "in-step", ...result, looked };
}

/** Writes down what this sync owns over there, and how it looked right after. */
async function remember(
  services: Services,
  row: SyncRow,
  seen: {
    wanted: Wanted;
    after: Map<string, There>;
    known: Known;
    held: Set<string>;
    missing: Set<string>;
  },
) {
  const items = [...seen.wanted]
    .filter(([key]) => seen.after.has(key) && !seen.missing.has(key) && !seen.held.has(key))
    .map(([key, { print }]) => ({
      orgId: row.orgId,
      syncId: row.id,
      key,
      print,
      mark: seen.after.get(key)!.mark ?? null,
    }))
    .filter(({ key, print, mark }) => {
      const old = seen.known.get(key);
      return !old?.print.equals(print) || old.mark !== mark;
    });
  const leave = factsOf(row.kind).stays || (row.options.deletes === "never" && !row.removing);
  const gone = [...seen.known.keys()].filter((key) => !seen.wanted.has(key) && (leave || !seen.after.has(key)));
  await services.system.transaction(async (tx) => {
    for (let i = 0; i < items.length; i += 500)
      await tx
        .insert(syncItems)
        .values(items.slice(i, i + 500))
        .onConflictDoUpdate({
          target: [syncItems.syncId, syncItems.key],
          set: { print: sql`excluded.print`, mark: sql`excluded.mark`, writtenAt: sql`now()` },
        });
    if (gone.length) await tx.delete(syncItems).where(and(eq(syncItems.syncId, row.id), inArray(syncItems.key, gone)));
  });
}

const free = or(isNull(syncs.busyUntil), lt(syncs.busyUntil, sql`now()`));
/** Runs one sync until nothing that it reads has changed in the meantime. */
export async function runSync(services: Services, { id, check = false }: { id: string; check?: boolean }) {
  const { system } = services;
  let last: SyncState | undefined;
  for (let round = 0; round < 20; round++) {
    const [row] = await system
      .update(syncs)
      .set({ ...hold, dirtyAt: null, state: "running" })
      .where(and(eq(syncs.id, id), round ? undefined : free, isNull(syncs.pausedAt), sql`state <> 'new'`))
      .returning({ row: syncs, before: sql<SyncState>`old.state` })
      .then((rows) => rows.map(({ row, before }) => ({ ...row, before: last ?? before })));
    if (!row) return;
    const started = Date.now();
    let outcome: Outcome;
    try {
      const result = await runOnce(services, row, check || row.failures > 0 || row.before !== "in-step");
      if (!result) return;
      outcome = result;
    } catch (error) {
      if (!(error instanceof ProviderError || error instanceof Refusal || error instanceof Blocked))
        services.log.error("A sync failed", { sync: id, error });
      outcome = { ...stateOf(error), ...nothing(), keys: error instanceof Blocked ? error.keys : [] };
    }
    last = outcome.state;
    if (row.removing && outcome.state === "in-step") {
      await finished(services, row, outcome, started);
      await system.delete(syncs).where(eq(syncs.id, id));
      return;
    }
    const good = outcome.state === "in-step" || outcome.state === "changed-there";
    const failures = good ? 0 : row.failures + 1;
    const wait = outcome.wait === 0 ? Math.min(3600, 30 * 2 ** Math.min(failures, 7)) : outcome.wait;
    await finished(services, row, outcome, started);
    await report(services, row, outcome, failures);
    // Released only when nothing changed since the start. Otherwise the same worker goes on, if that can help.
    const again = good || outcome.state === "blocked" || outcome.state === "asks";
    const [released] = await system
      .update(syncs)
      .set({
        busyUntil: null,
        state: outcome.state,
        problem: outcome.problem?.slice(0, 500) ?? null,
        keys: (outcome.keys ?? []).slice(0, 200),
        failures,
        ...(outcome.looked && { checkedAt: new Date() }),
        nextTryAt: wait ? sql`now() + make_interval(secs => ${wait})` : null,
        ...(good && { syncedAt: new Date(), plan: null, everything: false }),
      })
      .where(and(eq(syncs.id, id), again ? isNull(syncs.dirtyAt) : undefined))
      .returning({ id: syncs.id });
    if (released) return;
  }
}

const needsPerson: SyncState[] = ["refused", "blocked", "asks"];
const patience = 4;
/**
 * People hear about a sync that stopped once, and once more when it goes on.
 * A service that is down for some minutes is no news: that passes by itself.
 */
async function report(services: Services, row: SyncRow, { state, problem }: Outcome, failures: number) {
  const good = state === "in-step" || state === "changed-there";
  if (good ? !row.reportedAt : row.reportedAt || !(needsPerson.includes(state) || failures >= patience)) return;
  const where = { orgId: row.orgId, projectId: row.projectId };
  await asSystem(services, where, { id: row.id, name: `Sync: ${row.name}` }, async (ctx) => {
    const [now] = await ctx.tx
      .update(syncs)
      .set({ reportedAt: good ? null : new Date() })
      .where(eq(syncs.id, row.id))
      .returning();
    if (!now) return;
    const { slug } = await environmentFor(ctx.tx, row);
    const about = { id: row.id, name: row.name, kind: row.kind, environment: slug, path: row.path };
    if (good) return ctx.emit("sync.recovered", about);
    const reason = problem ?? "";
    ctx.emit("sync.failed", { ...about, state, problem: reason });
    const { name: project, slug: at } = ctx.project.row;
    const to = { tx: ctx.tx, jobs: services.jobs };
    await inform(to, where, await adminsOf(ctx.tx, row.projectId), {
      kind: "sync-failed",
      about: `${row.id}/${now.reportedAt!.toISOString()}`,
      data: { name: row.name, project, place: `${project}, ${slug}${row.path === "/" ? "" : row.path}`, reason },
      page: `/projects/${at}/syncs`,
    });
  });
  // The credential may be the reason, and then other syncs are next. It is looked at on its own.
  if (state === "refused") await services.jobs.send(services.system, "connections.check", { id: row.connectionId });
}

/** Kept when something was changed, or when the state is another one than before. */
async function finished(
  services: Services,
  row: SyncRow & { before: SyncState },
  { state, problem, created, updated, deleted, repaired }: Outcome,
  started: number,
) {
  const changed = created.length + updated.length + deleted.length > 0;
  if (!changed && (state === row.before || (state === "in-step" && row.before === "waiting"))) return;
  await inOrganization(services.app, row.orgId, async (tx) => {
    await tx.insert(syncRuns).values({
      orgId: row.orgId,
      syncId: row.id,
      seconds: Math.round((Date.now() - started) / 1000),
      state,
      problem: problem?.slice(0, 500) ?? null,
      created,
      updated,
      deleted,
      repaired,
    });
    await tx.execute(sql`delete from sync_runs where sync_id = ${row.id} and id not in
      (select id from sync_runs where sync_id = ${row.id} order by id desc limit 50)`);
  });
  await asSystem(
    services,
    { orgId: row.orgId, projectId: row.projectId },
    { id: row.id, name: `Sync: ${row.name}`, action: "syncs.ran" },
    async (ctx) => {
      ctx.note({ target: row.name, state, created, updated, deleted, repaired });
      if (problem) ctx.note({ problem });
    },
  );
}

/** Something that syncs read has changed. They run once the caller's work is stored. */
export async function wakeSyncs(ctx: Context, environment: Pick<Environment, "id" | "slug">) {
  const rows = await ctx.tx
    .update(syncs)
    .set({ dirtyAt: new Date() })
    .where(
      and(
        eq(syncs.projectId, ctx.project.row.id),
        sql`${syncs.state} <> 'new'`,
        sql`(${syncs.options}->>'auto')::boolean`,
        or(
          eq(syncs.environmentId, environment.id),
          sql`exists (select from unnest(${syncs.reads}) place where starts_with(place, ${`${environment.slug}/`}))`,
        ),
      ),
    )
    .returning({ id: syncs.id, pausedAt: syncs.pausedAt });
  for (const { id, pausedAt } of rows) if (!pausedAt) await ctx.services.jobs.send(ctx.tx, "syncs.run", { id });
}

/** Every minute: those whose time has come, those that were missed, and once an hour a look at the other side. */
export async function dueSyncs(services: Services) {
  const rows = await services.system
    .select({ id: syncs.id, dirty: syncs.dirtyAt })
    .from(syncs)
    .where(
      and(
        isNull(syncs.pausedAt),
        free,
        sql`${syncs.state} not in ('new', 'asks')`,
        or(
          and(isNotNull(syncs.nextTryAt), lt(syncs.nextTryAt, sql`now()`)),
          and(isNotNull(syncs.dirtyAt), isNull(syncs.nextTryAt), lt(syncs.dirtyAt, sql`now() - interval '1 minute'`)),
          and(isNull(syncs.nextTryAt), lt(syncs.checkedAt, sql`now() - interval '1 hour'`)),
          sql`${syncs.state} = 'running'`,
        ),
      ),
    )
    .limit(500);
  for (const { id, dirty } of rows) await services.jobs.send(services.system, "syncs.run", { id, check: !dirty });
}
