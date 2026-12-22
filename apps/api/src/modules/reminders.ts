import { environments, folders, organizations, projects, secrets } from "@hirz/db";
import { sql } from "drizzle-orm";
import type { Services } from "../core/context";
import { storeEvents } from "../core/events";
import { adminsOf, inform } from "./notices";

/**
 * Finds the secrets that are due, from nine in the morning where the
 * organisation is. The date moves on in the same transaction that stores the
 * mails, so two workers and a restart cannot send one twice, and a mail
 * server that is down delays them without losing them.
 */
export async function remind({ system, jobs }: Services) {
  await system.transaction(async (tx) => {
    type Due = { id: string; orgId: string; projectId: string; name: string; note: string | null; day: string };
    const { rows } = await tx.execute<Due & Record<"environment" | "path" | "project" | "slug", string>>(sql`
      with due as (
        update ${secrets} s set remind_on = (now() at time zone o.time_zone)::date + (s.reminder->>'everyDays')::int
        from ${organizations} o
        where o.id = s.org_id and s.deleted_at is null and s.remind_on <= (now() at time zone o.time_zone)::date
          and extract(hour from now() at time zone o.time_zone) >= 9
        returning s.*, (now() at time zone o.time_zone)::date::text as day
      )
      select due.id, due.org_id as "orgId", due.project_id as "projectId", due.name, due.reminder->>'note' as note, due.day,
        e.slug as environment, f.path, p.name as project, p.slug
      from due join ${projects} p on p.id = due.project_id and p.deleted_at is null
      join ${environments} e on e.id = due.environment_id join ${folders} f on f.id = due.folder_id
      order by due.project_id, due.id`);
    const by = { kind: "system", id: "reminders", name: "Hirz" };
    for (const { id, orgId, projectId, name, note, day, environment, path, project, slug } of rows) {
      const place = { orgId, projectId };
      await inform({ tx, jobs }, place, await adminsOf(tx, projectId), {
        kind: "reminder",
        about: `${id}/${day}`,
        data: { name, project, place: `${project}, ${environment}${path === "/" ? "" : path}`, reason: note ?? "" },
        page: `/projects/${slug}`,
      });
      await storeEvents({ tx, jobs }, place, by, [{ kind: "secret.due", data: { environment, path, name } }]);
    }
  });
}
