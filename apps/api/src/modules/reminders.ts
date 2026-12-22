import { members, organizations, projects, secrets } from "@hirz/db";
import { sql } from "drizzle-orm";
import type { Services } from "../core/context";

/**
 * Finds the secrets that are due, from nine in the morning where the
 * organisation is. The date moves on in the same transaction that stores the
 * mails, so two workers and a restart cannot send one twice, and a mail
 * server that is down delays them without losing them.
 */
export async function remind({ system, jobs }: Services) {
  await system.transaction(async (tx) => {
    const { rows } = await tx.execute<{ id: string; org_id: string; to: string | null }>(sql`
      with due as (
        update ${secrets} s set remind_on = (now() at time zone o.time_zone)::date + (s.reminder->>'everyDays')::int
        from ${organizations} o
        where o.id = s.org_id and s.deleted_at is null and s.remind_on <= (now() at time zone o.time_zone)::date
          and extract(hour from now() at time zone o.time_zone) >= 9
        returning s.id, s.project_id, s.org_id
      )
      select distinct due.id, due.org_id, m.user_id as "to" from due
      join ${projects} p on p.id = due.project_id and p.deleted_at is null
      join grants g on g.org_id = due.org_id and g.project_id = due.project_id and g.principal_kind = 'user' and g.role = 'admin'
        and (g.expires_at is null or g.expires_at > now())
      join ${members} m on m.org_id = due.org_id and m.user_id = g.principal_id and m.suspended_at is null`);
    for (const { id, org_id, to } of rows)
      await jobs.send(tx, "mail.send", { orgId: org_id, kind: "reminder", id, ...(to && { to }) });
  });
}
