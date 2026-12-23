import { hotText, type Queries } from "@hirz/db";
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

/** Both at once: every request that means something ends with this. */
const write = `with event as (
    insert into audit_events (id, org_id, project_id, actor_kind, actor_id, actor_name, on_behalf_of, action, outcome,
      target, ip, client, request_id, details)
    values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
  )
  insert into audit_waiting (org_id, stream_id, event_id) select org_id, id, $1 from audit_streams where org_id = $2`;

export async function record(db: Queries, entry: AuditEntry) {
  const { actor } = entry;
  await hotText(db, "audit", write, [
    Bun.randomUUIDv7(),
    entry.orgId,
    entry.projectId ?? null,
    actor.kind,
    actor.id,
    actor.name,
    actor.assumedBy ? `${actor.assumedBy.name} (${actor.assumedBy.id})` : null,
    entry.action,
    entry.outcome,
    entry.target ?? null,
    entry.ip,
    entry.client?.slice(0, 200) ?? null,
    entry.requestId,
    JSON.stringify(entry.details ?? {}),
  ]);
}
