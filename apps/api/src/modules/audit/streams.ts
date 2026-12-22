import { type StreamKind, streamSettings } from "@hirz/contracts";
import { auditEvents, auditStreams, auditWaiting, inOrganization, outer } from "@hirz/db";
import { ProviderError } from "@hirz/providers";
import { and, asc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { Services } from "../../core/context";
import { Refusal } from "../../core/errors";
import { openHidden } from "../../core/hidden";
import { type Event, showEvent } from "./events";
import { targets } from "./targets";

export type Stream = typeof auditStreams.$inferSelect;
const batch = { events: 500, bytes: 800_000 };

export async function sendTo(services: Services, stream: Stream, events: Event[]) {
  const hidden = await inOrganization(services.app, stream.orgId, (tx) =>
    openHidden(services, tx, stream.orgId, stream),
  );
  const kind = stream.kind as StreamKind;
  const settings = streamSettings[kind].parse({ ...stream.settings, ...hidden });
  await targets[kind](services, settings as never, events);
}
/** As many as fit in one message, and always at least one. */
function fitting(events: Event[]) {
  let size = 0;
  const end = events.findIndex((event, i) => {
    size += Buffer.byteLength(JSON.stringify(event));
    return i > 0 && size > batch.bytes;
  });
  return end < 0 ? events : events.slice(0, end);
}

/**
 * Sends what waits, oldest first. An event leaves the list only after the
 * other system confirmed it. When it does not, nothing behind it is sent, and
 * the next try comes later and later, up to a quarter of an hour.
 */
async function deliverTo(services: Services, id: string) {
  const { system } = services;
  const hold = { busyUntil: sql`now() + interval '2 minutes'` };
  const free = or(isNull(auditStreams.busyUntil), lt(auditStreams.busyUntil, sql`now()`));
  const [stream] = await system
    .update(auditStreams)
    .set(hold)
    .where(and(eq(auditStreams.id, id), free))
    .returning();
  if (!stream) return;
  try {
    for (let round = 0; round < 1000; round++) {
      const rows = await system
        .select({ event: auditEvents })
        .from(auditWaiting)
        .innerJoin(auditEvents, eq(auditEvents.id, auditWaiting.eventId))
        // Work that is still being written down may belong in front of what is there already.
        .where(and(eq(auditWaiting.streamId, id), lt(auditEvents.at, sql`now() - interval '5 seconds'`)))
        .orderBy(asc(auditWaiting.eventId))
        .limit(batch.events);
      if (!rows.length) break;
      const events = fitting(rows.map(({ event }) => showEvent(event)));
      await sendTo(services, stream, events);
      await system.delete(auditWaiting).where(
        and(
          eq(auditWaiting.streamId, id),
          inArray(
            auditWaiting.eventId,
            events.map((event) => event.id),
          ),
        ),
      );
      const [still] = await system
        .update(auditStreams)
        .set({ ...hold, sentAt: new Date(), failingSince: null, failures: 0, nextTryAt: null, lastError: null })
        .where(and(eq(auditStreams.id, id), isNull(auditStreams.pausedAt)))
        .returning({ id: auditStreams.id });
      if (!still) break;
    }
  } catch (error) {
    const said = error instanceof ProviderError || error instanceof Refusal ? error.message : "It failed on our side.";
    const minutes = Math.min(15, 2 ** stream.failures);
    await system
      .update(auditStreams)
      .set({
        failingSince: stream.failingSince ?? new Date(),
        failures: stream.failures + 1,
        nextTryAt: sql`now() + make_interval(mins => ${minutes})`,
        lastError: said.slice(0, 300),
      })
      .where(eq(auditStreams.id, id));
    services.log.warn("Audit events could not be delivered", { stream: id, error });
  } finally {
    await system.update(auditStreams).set({ busyUntil: null }).where(eq(auditStreams.id, id));
  }
}

export async function deliverAudit(services: Services) {
  const due = await services.system
    .select({ id: auditStreams.id })
    .from(auditStreams)
    .where(
      and(
        isNull(auditStreams.pausedAt),
        or(isNull(auditStreams.nextTryAt), lt(auditStreams.nextTryAt, sql`now()`)),
        sql`exists (select from audit_waiting w where w.stream_id = ${outer(auditStreams.id)})`,
      ),
    );
  // One slow system does not hold the others up.
  await Promise.all(due.map(({ id }) => deliverTo(services, id)));
}
