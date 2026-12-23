import { sql } from "drizzle-orm";
import type { Services } from "../core/context";

/** What has an end, ends here. Every statement may run twice without harm. */
const steps: Record<string, ReturnType<typeof sql>> = {
  "answers kept for repeated requests": sql`delete from idempotency_keys where created_at < now() - interval '24 hours'`,
  "limit counters": sql`delete from rate_limits where resets_at < now()`,
  "used proofs": sql`delete from used_proofs where expires_at < now()`,
  "agent codes": sql`delete from agent_codes where expires_at < now()`,
  "sign-ins nobody finished": sql`delete from sign_in_requests where expires_at < now()`,
  "sign-in codes": sql`delete from device_logins where expires_at < now()`,
  "ended links": sql`delete from shares where expires_at < now() - interval '7 days'`,
  "old invitations": sql`delete from invitations where accepted_at is null and expires_at < now() - interval '30 days'`,
  "requests nobody answered": sql`update requests set status = 'expired', closed_at = now() where status = 'open' and expires_at < now()`,
  "rotations nobody approved": sql`delete from rotations r using requests q where q.id = r.request_id and q.status not in ('open', 'merged')`,
  // What was made at other services has to be taken away first.
  "organisations closed 30 days ago": sql`delete from organizations o where o.state = 'closed' and o.state_since < now() - interval '30 days'
    and not exists (select from leases l where l.org_id = o.id and l.state <> 'ended' and l.expires_at > now() - interval '30 days')`,
  "projects deleted 30 days ago": sql`delete from projects where deleted_at < now() - interval '30 days'`,
  "ended tokens": sql`delete from tokens t where coalesce(revoked_at, expires_at) < now() - interval '90 days'
    and not exists (select from leases l where l.token_id = t.id and l.state <> 'ended')`,
  "leases of last season": sql`delete from leases where ended_at < now() - interval '90 days'`,
  "questions of agents that nobody answered": sql`update agent_asks set state = 'expired' where state in ('open', 'approved') and expires_at < now()`,
  "what agents asked for last season": sql`delete from agent_requests where at < now() - interval '90 days'`,
  // Something that another system still has to get stays until it was sent.
  "audit events past their time": sql`delete from audit_events e using organizations o where o.id = e.org_id
    and (o.settings->>'auditRetentionDays') is not null and e.at < now() - make_interval(days => (o.settings->>'auditRetentionDays')::int)
    and not exists (select from audit_waiting w join audit_streams s on s.id = w.stream_id where w.event_id = e.id and s.paused_at is null)`,
  "events that waited for nothing": sql`delete from audit_waiting w where not exists (select from audit_events e where e.id = w.event_id)`,
  "events of the last weeks": sql`delete from project_events where at < now() - interval '14 days'`,
  "old tries of webhooks": sql`delete from webhook_tries t where t.id <=
    (select id from webhook_tries o where o.webhook_id = t.webhook_id order by id desc offset 100 limit 1)`,
  "old runs of rotations": sql`delete from rotation_runs r where r.id <=
    (select id from rotation_runs o where o.rotation_id = r.rotation_id order by id desc offset 200 limit 1)`,
  // The newest one for each certificate stays: it says whose certificate that is.
  "orders of programs that are over": sql`delete from certificate_orders o where o.expires_at < now() and (
    o.state <> 'done' or o.certificate_id is null
    or exists (select from certificates c where c.id = o.certificate_id and (c.state <> 'on' or c.ends_at < now()))
    or exists (select from certificate_versions v where v.certificate_id = o.certificate_id and v.version = o.version and v.ends_at < now())
      and exists (select from certificate_orders n where n.certificate_id = o.certificate_id and n.client_id = o.client_id
        and n.account_id is not distinct from o.account_id and n.state = 'done' and n.id > o.id))`,
  "old notices": sql`delete from notices where created_at < now() - interval '90 days'`,
  "old versions": sql`delete from secret_versions v using secrets s, projects p where s.id = v.secret_id and p.id = s.project_id and p.keep_versions > 0
    and v.version <= s.version - p.keep_versions and v.created_at < now() - interval '1 day'`,
};

export async function cleanUp({ system, log }: Services) {
  for (const [what, statement] of Object.entries(steps)) {
    const { rowCount } = await system.execute(statement);
    if (rowCount) log.info("Cleaned up", { what, count: rowCount });
  }
}
