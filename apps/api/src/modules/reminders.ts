import { environments, members, organizations, projects, secrets } from "@hirz/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Services } from "../core/context";

/**
 * Tells the people who look after a project that a secret is due. The date
 * moves on in the same statement that finds it, so two workers and a restart
 * cannot send it twice.
 */
export async function remind({ system, mail, log, settings }: Services) {
  const due = await system.execute<{
    id: string;
    name: string;
    note: string | null;
    project_id: string;
    environment_id: string;
    org_id: string;
  }>(sql`
    update ${secrets} s set remind_on = (now() at time zone o.time_zone)::date + (s.reminder->>'everyDays')::int
    from ${organizations} o
    where o.id = s.org_id and s.deleted_at is null and s.remind_on <= (now() at time zone o.time_zone)::date
      and extract(hour from now() at time zone o.time_zone) >= 9
    returning s.id, s.name, s.reminder->>'note' as note, s.project_id, s.environment_id, s.org_id`);
  for (const row of due.rows) {
    const [place] = await system
      .select({ project: projects.name, slug: projects.slug, environment: environments.name })
      .from(environments)
      .innerJoin(projects, eq(projects.id, environments.projectId))
      .where(and(eq(environments.id, row.environment_id), isNull(projects.deletedAt)));
    if (!place) continue;
    const people = await system.execute<{ email: string }>(sql`
      select distinct u.email from auth."user" u join ${members} m on m.user_id = u.id::text and m.org_id = ${row.org_id} and m.suspended_at is null
      join grants g on g.org_id = m.org_id and g.project_id = ${row.project_id} and g.principal_kind = 'user' and g.principal_id = m.user_id and g.role = 'admin'
        and (g.expires_at is null or g.expires_at > now())`);
    for (const { email } of people.rows) {
      await mail({
        to: email,
        subject: `Time to change ${row.name} in ${place.project}`,
        text: `${row.name} (${place.project}, ${place.environment}) is due to be changed.${row.note ? `\n\n${row.note}` : ""}\n\n${settings.HIRZ_URL}/projects/${place.slug}`,
      }).catch((error) => log.error("A reminder could not be mailed", { error, secret: row.id }));
    }
  }
}
