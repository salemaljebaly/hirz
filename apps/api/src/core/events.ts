import { type EventData, type EventKind, eventData } from "@hirz/contracts";
import { eventCounters, projectEvents, type Queries, webhooks } from "@hirz/db";
import { eq, sql } from "drizzle-orm";
import type { Actor } from "./context";
import type { Jobs } from "./jobs";

type Lazy<T> = T | (() => Promise<T | undefined>);
export type Emit = <K extends EventKind>(kind: K, data: Lazy<EventData<K>>) => void;
export type Pending = { kind: EventKind; data: Lazy<Record<string, unknown>> };
export const eventsChannel = "hirz_events";
export type By = { kind: string; id: string; name: string };
export const byActor = ({ kind, id, name }: Actor): By => ({ kind, id, name });

/**
 * Writes events in the transaction that made them. The counter of the project
 * stays held until its end, so whoever has seen number 7 will never see a 6
 * appear behind it. Call it last: nobody else can report meanwhile.
 */
export async function storeEvents(
  { tx, jobs }: { tx: Queries; jobs: Jobs },
  place: { orgId: string; projectId: string },
  by: By,
  pending: Pending[],
) {
  const rows: { kind: string; data: Record<string, unknown> }[] = [];
  for (const { kind, data } of pending) {
    const full = typeof data === "function" ? await data() : data;
    // The schema says what may leave. Everything else is cut off here.
    if (full) rows.push({ kind, data: eventData[kind].parse(full) });
  }
  if (!rows.length) return;
  const [counter] = await tx
    .insert(eventCounters)
    .values({ ...place, last: rows.length })
    .onConflictDoUpdate({
      target: eventCounters.projectId,
      set: { last: sql`${eventCounters.last} + ${rows.length}` },
    })
    .returning();
  const first = counter!.last - rows.length + 1;
  await tx.insert(projectEvents).values(rows.map((row, i) => ({ ...place, by, number: first + i, ...row })));
  await tx.execute(sql`select pg_notify(${eventsChannel}, ${place.projectId})`);
  if (await tx.$count(webhooks, eq(webhooks.projectId, place.projectId)))
    await jobs.send(tx, "webhooks.deliver", { projectId: place.projectId });
}
