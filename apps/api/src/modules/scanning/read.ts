import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fingerprint } from "@hirz/crypto";
import { connections, leaks, projects, repositories } from "@hirz/db";
import {
  bring,
  lookAt,
  type Outline,
  ProviderError,
  type Remote,
  type Repositories,
  type RepositoryThere,
} from "@hirz/providers";
import { allowedIn, allowedName, cover } from "@hirz/scan";
import { fileAt, type Leak, Pack, PackProblem, scanHistory } from "@hirz/scan/git";
import { and, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { asSystem } from "../../core/as-system";
import type { Context, Services } from "../../core/context";
import { Refusal } from "../../core/errors";
import { reasonOf, serviceOf } from "../connections";
import { adminsOf, inform } from "../notices";

export type RepositoryRow = typeof repositories.$inferSelect;
export const who = { id: "leak-scan", name: "Leak scan" };
/** Files that are larger are left out. Nobody writes them by hand. */
const largest = 5_000_000;
/** What one read may bring. A history that is longer is read from its end. */
const limits = { bytes: 2 ** 30, depths: [undefined, 1000, 50, 1] };
const minutes = 35;
const busy = sql`now() + interval '40 minutes'`;
const free = or(isNull(repositories.busyUntil), lte(repositories.busyUntil, sql`now()`));
/** Seconds between two looks. A service that calls us is asked less, and still sometimes, because a call can get lost. */
const often = { asking: 30, told: 300 };
/** So many failures in a row, before anybody is told. A service that is down for a moment is no news. */
const patience = 4;

class TooLong extends Error {}

/** Brings what is new into one file and opens it. */
async function packOf(remote: Remote, outline: Outline, row: RepositoryRow, want: string[], signal: AbortSignal) {
  const folder = await mkdtemp(join(tmpdir(), "hirz-read-"));
  try {
    const path = join(folder, "pack");
    const have = [...new Set(Object.values(row.heads))].slice(0, 5000);
    for (const depth of limits.depths) {
      const file = await open(path, "w");
      let size = 0;
      try {
        for await (const part of bring(remote, outline, { want, have, largest, signal, ...(depth && { depth }) })) {
          size += part.length;
          if (size > limits.bytes) throw new TooLong();
          await file.writeFile(part);
        }
      } catch (error) {
        if (error instanceof TooLong) continue;
        throw error;
      } finally {
        await file.close();
      }
      // It stays open when its name is gone, and takes no memory of its own.
      return { pack: await Pack.open(size ? Bun.mmap(path) : new Uint8Array(), signal), partial: !!depth };
    }
    throw new ProviderError(remote.provider, 400, "too_large", "Even its newest commit is larger than 1 GB.");
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

type News = {
  there: RepositoryThere;
  outline: Outline;
  found?: { leaks: Leak[]; commits: number; more: boolean; partial: boolean; allowed: string[] | undefined };
};

async function look(from: Repositories, row: RepositoryRow, pushed: string[]): Promise<News> {
  const signal = AbortSignal.timeout(minutes * 60_000);
  let there: RepositoryThere = { id: row.externalId, name: row.name, url: row.url };
  const outline = await lookAt(from.remote(there)).catch(async (error) => {
    // It has another name now, or it is gone. Only the service knows which.
    if (!(error instanceof ProviderError && (error.status === 404 || (error.status >= 300 && error.status < 400))))
      throw error;
    there = await from.again(row.externalId);
    return lookAt(from.remote(there));
  });
  const old = new Set(Object.values(row.heads));
  const want = [...new Set(Object.values(outline.heads))].filter((hash) => !old.has(hash));
  // What was pushed and taken back a moment later has leaked all the same.
  const lost = pushed.filter((hash) => !old.has(hash) && !want.includes(hash));
  if (!want.length && !lost.length) return { there, outline };
  const remote = from.remote(there);
  type Brought = { pack: Pack | undefined; partial: boolean };
  const { pack, partial } = await packOf(remote, outline, row, [...want, ...lost], signal).catch(
    async (error): Promise<Brought> => {
      // Some services show nothing that is in no branch any more. Then the rest is read without it.
      if (!lost.length || !(error instanceof ProviderError) || error.mayPass) throw error;
      return want.length ? packOf(remote, outline, row, want, signal) : { pack: undefined, partial: false };
    },
  );
  if (!pack) return { there, outline };
  const { leaks: all, commits, more } = await scanHistory(pack, { largest, signal });
  const text = outline.main && fileAt(pack, outline.main, allowedName);
  const allowed = text === undefined ? undefined : text ? [...allowedIn(text)].slice(0, 10_000) : [];
  return { there, outline, found: { leaks: all, commits, more, partial, allowed } };
}

/** What was found becomes findings of the project. The secret itself ends here: only its mark goes on. */
async function keep(ctx: Context, row: RepositoryRow, { there, outline, found }: News) {
  const { tx, org, services } = ctx;
  const [now] = await tx.select().from(repositories).where(eq(repositories.id, row.id)).for("update");
  if (!now) return;
  const changed = JSON.stringify(row.heads) !== JSON.stringify(outline.heads);
  // A push that nobody told us about: the call got lost, or the service never makes one.
  const told = !changed || !row.lastLookAt ? now.told : !!now.hookHeardAt && now.hookHeardAt > row.lastLookAt;
  const partial = now.partial || !!found?.partial;
  const words = [
    found?.more && "There are more than 5000 findings in one read. The rest is left out.",
    partial && !now.partial && "Its history is longer than 1 GB, so only the newest commits of each branch were read.",
  ].filter(Boolean);
  const allowed = new Set(found?.allowed ?? now.allowed);
  await tx
    .update(repositories)
    .set({
      ...{ name: there.name, url: there.url, heads: outline.heads, partial, told, allowed: [...allowed] },
      ...{ busyUntil: null, failures: 0, problem: words.join(" ") || null, reportedAt: null },
      commits: now.commits + (found?.commits ?? 0),
      lastLookAt: sql`now()`,
      // Somebody may have asked for another look meanwhile.
      nextLookAt: sql`coalesce(${repositories.nextLookAt}, now() + ${told ? often.told : often.asking} * interval '1 second')`,
    })
    .where(eq(repositories.id, row.id));
  const about = { id: row.id, name: there.name };
  if (now.reportedAt) ctx.emit("repository.recovered", about);
  if (!found) return;

  const { fingerprintKey } = await ctx.project.keys();
  const fine = { state: "fine", closedBy: allowedName, closedAt: new Date() } as const;
  const rows = found.leaks.map((one) => ({
    ...{ orgId: org.id, projectId: row.projectId, repositoryId: row.id },
    ...{ rule: one.rule, title: one.title, name: one.name?.slice(0, 200) ?? null, path: one.path, line: one.line },
    ...{ commit: one.commit, author: one.author.slice(0, 200), committedAt: new Date(one.committedAt) },
    ...{ shown: cover(one.value), fingerprint: one.fingerprint },
    mark: fingerprint(fingerprintKey, one.value),
    markOfFile: fingerprint(fingerprintKey, `${one.value}\n`),
    ...(allowed.has(one.fingerprint) && fine),
  }));
  const fresh: (typeof leaks.$inferSelect)[] = [];
  for (let i = 0; i < rows.length; i += 500)
    fresh.push(
      ...(await tx
        .insert(leaks)
        .values(rows.slice(i, i + 500))
        .onConflictDoNothing()
        .returning()),
    );
  if (found.allowed?.length)
    await tx
      .update(leaks)
      .set(fine)
      .where(and(eq(leaks.repositoryId, row.id), eq(leaks.state, "open"), inArray(leaks.fingerprint, found.allowed)));
  const open = fresh.filter(({ state }) => state === "open");
  ctx.note({ target: there.name, commits: found.commits, found: open.length });
  if (!open.length) return;
  ctx.emit("leaks.found", {
    ...about,
    count: open.length,
    leaks: open
      .slice(0, 20)
      .map(({ id, title, path, line, commit, author }) => ({ id, title, path, line, commit, author })),
  });
  const { name: project, slug } = ctx.project.row;
  await inform({ tx, jobs: services.jobs }, row, await adminsOf(tx, row.projectId), {
    kind: "leaks-found",
    about: `${row.id}/${open[0]!.id}`,
    data: { name: there.name, project, place: project, count: String(open.length) },
    page: `/projects/${slug}/leaks`,
  });
}

async function failed(ctx: Context, row: RepositoryRow, error: unknown) {
  const problem = error instanceof PackProblem ? "What the service sent cannot be read." : reasonOf(error);
  const failures = row.failures + 1;
  const wait = Math.max(
    error instanceof ProviderError ? (error.wait ?? 0) : 0,
    Math.min(3600, 30 * 2 ** Math.min(failures, 7)),
  );
  // A credential that is refused does not get better by waiting.
  const bad = !row.reportedAt && (failures >= patience || (error instanceof ProviderError && !error.mayPass));
  const [now] = await ctx.tx
    .update(repositories)
    .set({
      ...{ failures, problem, busyUntil: null, nextLookAt: sql`now() + ${wait} * interval '1 second'` },
      ...(bad && { reportedAt: new Date() }),
    })
    .where(eq(repositories.id, row.id))
    .returning();
  ctx.note({ target: row.name, problem });
  if (!now || !bad) return;
  ctx.emit("repository.failed", { id: row.id, name: row.name, problem });
  const { name: project, slug } = ctx.project.row;
  await inform({ tx: ctx.tx, jobs: ctx.services.jobs }, row, await adminsOf(ctx.tx, row.projectId), {
    kind: "repository-failed",
    about: `${row.id}/${now.reportedAt!.toISOString()}`,
    data: { name: row.name, project, place: project, reason: problem },
    page: `/projects/${slug}/leaks`,
  });
}

/** Looks whether something was pushed, and reads it. Reading takes a while, so it holds no transaction. */
export async function readRepository(services: Services, { id, pushed = [] }: { id: string; pushed?: string[] }) {
  const { system } = services;
  const [row] = await system
    .update(repositories)
    .set({ busyUntil: busy, nextLookAt: null })
    .where(and(eq(repositories.id, id), free, lte(repositories.nextLookAt, sql`now()`)))
    .returning();
  if (!row) return;
  try {
    const [connection] = await system.select().from(connections).where(eq(connections.id, row.connectionId));
    const service = await serviceOf(services, system, connection!);
    const news = await look(service.repositories!, row, pushed);
    // A look that found nothing is no news for the audit log.
    const action = news.found ? { action: "repositories.read" } : {};
    await asSystem(services, row, { ...who, ...action }, (ctx) => keep(ctx, row, news));
  } catch (error) {
    const known = error instanceof ProviderError || error instanceof Refusal || error instanceof PackProblem;
    if (!known) services.log.error("A repository could not be read", { repository: id, error });
    const denied = error instanceof ProviderError && error.denied;
    if (denied) await services.jobs.send(system, "connections.check", { id: row.connectionId });
    await asSystem(services, row, { ...who, action: "repositories.read" }, (ctx) => failed(ctx, row, error));
  }
  await again(services, eq(repositories.id, id));
}

/** Those that are due before the clock of the scheduler strikes again get a job of their own. */
async function again({ system, jobs }: Services, only?: ReturnType<typeof eq>) {
  const rows = await system
    .select({ id: repositories.id, at: repositories.nextLookAt })
    .from(repositories)
    .innerJoin(projects, eq(projects.id, repositories.projectId))
    .where(
      and(only, isNull(projects.deletedAt), free, lte(repositories.nextLookAt, sql`now() + interval '59 seconds'`)),
    )
    .limit(5000);
  for (const { id, at } of rows)
    await jobs.send(system, "repositories.read", { id }, { startAfter: at!, singletonKey: `${id}/${at!.getTime()}` });
}
export async function dueRepositories(services: Services) {
  await closeChanged(services);
  await again(services);
}

/**
 * A leaked value that some secret of the project had, and that none has now,
 * opens nothing any more. While a rotation still lets the old one work, it does.
 */
export const isChanged = sql<boolean>`(
  exists (
    select from secret_versions v join secrets s on s.id = v.secret_id
    where v.project_id = leaks.project_id and v.fingerprint in (leaks.mark, leaks.mark_of_file) and s.deleted_at is null
  ) and not exists (
    select from secret_versions v
    join secrets s on s.id = v.secret_id
    left join rotations r on s.managed_by = 'rotation:' || r.id::text
    where v.project_id = leaks.project_id and v.fingerprint in (leaks.mark, leaks.mark_of_file) and s.deleted_at is null
      and (s.version = v.version or r.old_ends_at is not null)
  )
)`;
export async function closeChanged(services: Services, only?: ReturnType<typeof eq>) {
  const rows = await services.system
    .select({ orgId: leaks.orgId, projectId: leaks.projectId, ids: sql<string[]>`array_agg(${leaks.id})` })
    .from(leaks)
    .where(and(eq(leaks.state, "open"), only, isChanged))
    .groupBy(leaks.orgId, leaks.projectId)
    .limit(1000);
  for (const { ids, ...where } of rows)
    await asSystem(services, where, { ...who, action: "leaks.changed" }, async (ctx) => {
      const closed = await ctx.tx
        .update(leaks)
        .set({ state: "changed", closedBy: who.name, closedAt: new Date() })
        .where(and(inArray(leaks.id, ids), eq(leaks.state, "open"), isChanged))
        .returning();
      const names = await ctx.tx.select({ id: repositories.id, name: repositories.name }).from(repositories);
      const nameOf = new Map(names.map(({ id, name }) => [id, name]));
      for (const { id, repositoryId, title, path } of closed)
        ctx.emit("leak.closed", { id, name: nameOf.get(repositoryId) ?? "", title, path, as: "changed" });
      ctx.note({ closed: closed.length });
    });
}
