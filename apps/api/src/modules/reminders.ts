import { environments, members, organizations, projects, secrets } from "@hirz/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Services } from "../core/context";
import type { JobData } from "../core/jobs";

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

/** One mail to one person. Everything it says is read when it is sent. */
async function reminder({ system, mail, settings }: Services, { id, to }: JobData["mail.send"]) {
  const [row] = await system
    .select({
      name: secrets.name,
      reminder: secrets.reminder,
      project: projects.name,
      slug: projects.slug,
      environment: environments.name,
    })
    .from(secrets)
    .innerJoin(environments, eq(environments.id, secrets.environmentId))
    .innerJoin(projects, eq(projects.id, secrets.projectId))
    .where(and(eq(secrets.id, id), isNull(secrets.deletedAt), isNull(projects.deletedAt)));
  const person = await system.execute<{ email: string }>(sql`select email from auth."user" where id::text = ${to}`);
  const email = person.rows[0]?.email;
  if (!row || !email) return;
  const note = row.reminder?.note;
  await mail({
    to: email,
    subject: `Time to change ${row.name} in ${row.project}`,
    text: `${row.name} (${row.project}, ${row.environment}) is due to be changed.${note ? `\n\n${note}` : ""}\n\n${settings.HIRZ_URL}/projects/${row.slug}`,
  });
}
const mails: Record<string, (services: Services, data: JobData["mail.send"]) => Promise<void>> = { reminder };
export async function sendMail(services: Services, data: JobData["mail.send"]) {
  await mails[data.kind]?.(services, data);
}
