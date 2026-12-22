import { auditEvents, type Queries } from "@hirz/db";
import { sql } from "drizzle-orm";
import type { Actor } from "./context";

export type AuditEntry = {
  orgId: string;
  actor: Actor;
  action: string;
  outcome: "allowed" | "refused" | "failed" | "unknown";
  target?: string | undefined;
  projectId?: string | undefined;
  ip: string;
  client: string | null;
  requestId: string;
  details?: Record<string, unknown>;
};

export async function record(db: Queries, entry: AuditEntry) {
  const { actor } = entry;
  const eventId = Bun.randomUUIDv7();
  await db.insert(auditEvents).values({
    id: eventId,
    orgId: entry.orgId,
    projectId: entry.projectId ?? null,
    actorKind: actor.kind,
    actorId: actor.id,
    actorName: actor.name,
    onBehalfOf: actor.assumedBy ? `${actor.assumedBy.name} (${actor.assumedBy.id})` : null,
    action: entry.action,
    outcome: entry.outcome,
    target: entry.target ?? null,
    ip: entry.ip,
    client: entry.client?.slice(0, 200) ?? null,
    requestId: entry.requestId,
    details: entry.details ?? {},
  });
  await db.execute(sql`insert into audit_waiting (org_id, stream_id, event_id)
    select org_id, id, ${eventId} from audit_streams where org_id = ${entry.orgId}`);
}
