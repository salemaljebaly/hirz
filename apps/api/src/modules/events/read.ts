import type { AnswerInput, contract } from "@hirz/contracts";
import { eventCounters, projectEvents, type Queries } from "@hirz/db";
import { matches } from "@hirz/permissions";
import { and, asc, desc, eq, gt, inArray, lt, sql } from "drizzle-orm";
import type { ProjectContext } from "../../core/context";

export type EventRow = typeof projectEvents.$inferSelect;
export type Shown = AnswerInput<typeof contract.events.list>["items"][number];
export type Filter = { events: string[]; environments: string[]; path: string };
type Change = { name: string; path: string; from?: { name: string; path: string } };

export const eventsAfter = (db: Queries, projectId: string, after: number, limit: number, kinds?: string[]) =>
  db
    .select()
    .from(projectEvents)
    .where(
      and(
        eq(projectEvents.projectId, projectId),
        gt(projectEvents.number, after),
        kinds?.length ? inArray(projectEvents.kind, kinds) : undefined,
      ),
    )
    .orderBy(asc(projectEvents.number))
    .limit(limit);
export const eventsBefore = (db: Queries, projectId: string, before: number | undefined, limit: number) =>
  db
    .select()
    .from(projectEvents)
    .where(and(eq(projectEvents.projectId, projectId), before ? lt(projectEvents.number, before) : undefined))
    .orderBy(desc(projectEvents.number))
    .limit(limit);
export async function lastEvent(db: Queries, projectId: string) {
  const [row] = await db
    .select({ last: eventCounters.last })
    .from(eventCounters)
    .where(eq(eventCounters.projectId, projectId));
  return row?.last ?? 0;
}
/** The number before the oldest event that is still kept. Whoever stopped before it has missed something. */
export async function forgotten(db: Queries, projectId: string) {
  const [row] = await db
    .select({ first: sql<number | null>`min(${projectEvents.number})::float8` })
    .from(projectEvents)
    .where(eq(projectEvents.projectId, projectId));
  return row?.first ? row.first - 1 : lastEvent(db, projectId);
}

/** The event as far as it is wanted, or nothing. A list of changes keeps only those that match. */
export function wanted(row: EventRow, { events, environments, path }: Filter): EventRow | undefined {
  if (events.length && !events.includes(row.kind)) return;
  const data = row.data as { environment?: string; path?: string; changes?: Change[]; more?: number };
  if (data.environment && environments.length && !environments.some((e) => matches(e, data.environment!))) return;
  if (path === "/**") return row;
  if (data.path !== undefined) return matches(path, data.path) ? row : undefined;
  return narrowed(row, (change) => matches(path, change.path) || (!!change.from && matches(path, change.from.path)));
}
function narrowed(row: EventRow, keep: (change: Change) => boolean): EventRow | undefined {
  const { changes, more } = row.data as { changes?: Change[]; more?: number };
  if (!changes) return row;
  const rest = changes.filter(keep);
  if (rest.length === changes.length) return row;
  return rest.length || more ? { ...row, data: { ...row.data, changes: rest } } : undefined;
}

/** The event as far as this person may know about it. */
export function visible(row: EventRow, project: ProjectContext, principal: string): EventRow | undefined {
  const { environment, path, name, requester } = row.data as Record<string, string>;
  const place = { ...(environment && { environment }), ...(path && { path }) };
  switch (row.kind) {
    case "secrets.changed":
      return narrowed(row, (change) =>
        [change, change.from].every(
          (at) => !at || project.can("secrets.list", { ...place, path: at.path, name: at.name }),
        ),
      );
    case "secret.due":
      return project.can("secrets.list", { ...place, ...(name && { name }) }) ? row : undefined;
    case "sync.failed":
    case "sync.recovered":
      return project.can("syncs.read", place) ? row : undefined;
    case "request.opened":
    case "request.closed":
      return project.can("access.read") || (requester && row.by.id === principal) ? row : undefined;
    default:
      return project.can("webhooks.manage") ? row : undefined;
  }
}

export const showEvent = (row: EventRow, project: { id: string; slug: string; name: string }): Shown => ({
  id: String(row.number),
  kind: row.kind as Shown["kind"],
  at: row.at.toISOString(),
  project: { id: project.id, slug: project.slug, name: project.name },
  by: row.by,
  data: row.data,
});
