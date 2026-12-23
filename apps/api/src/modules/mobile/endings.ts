import { iosNames } from "@hirz/contracts";
import { environments } from "@hirz/db";
import { eq, sql } from "drizzle-orm";
import { asSystem } from "../../core/as-system";
import type { Services } from "../../core/context";
import { adminsOf, inform } from "../notices";
import { appsIn } from ".";
import { daysLeft } from "./facts";

/** What ended longer ago than this was told when it happened. */
const gone = -7;
/** The day out of those that the project chose which has come, or none yet. Zero is the end itself. */
const dayOf = (left: number, chosen: number[]) =>
  left <= gone ? undefined : left <= 0 ? 0 : [...chosen].sort((a, b) => a - b).find((day) => left <= day);

/**
 * Certificates and profiles of Apple last a year, and nobody can build on the
 * day after. They are opened here, because only they know when they end.
 */
export async function tellMobileEndings(services: Services) {
  const { rows } = await services.system.execute<{ orgId: string; projectId: string }>(sql`
    select distinct s.org_id as "orgId", s.project_id as "projectId" from secrets s
    join projects p on p.id = s.project_id and p.deleted_at is null
    join organizations o on o.id = s.org_id and o.state <> 'closed'
    where s.file is not null and s.deleted_at is null and s.owner_id is null
      and (s.name = ${iosNames.certificate} or s.name = ${iosNames.profile} or starts_with(s.name, ${`${iosNames.profile}_`}))
    order by 2`);
  for (const where of rows) {
    try {
      await asSystem(services, where, { id: "mobile", name: "Hirz" }, async (ctx) => {
        const { row: project } = ctx.project;
        const all = await ctx.tx.select().from(environments).where(eq(environments.projectId, project.id));
        const told = new Set<string>();
        for (const environment of all)
          for (const { ios } of await appsIn(ctx, environment)) {
            const { certificate, profiles = [] } = ios ?? {};
            const ending = [
              ...(certificate
                ? [{ kind: "signing", id: certificate.sha256, name: certificate.owner, until: certificate.until }]
                : []),
              ...profiles.flatMap(({ profile }) =>
                profile ? [{ kind: "profile", id: profile.uuid, name: profile.name, until: profile.until }] : [],
              ),
            ];
            for (const { kind, id, name, until } of ending) {
              const day = dayOf(daysLeft(until), project.certificateAlerts);
              // The same certificate often signs in more than one environment.
              if (day === undefined || told.has(id)) continue;
              told.add(id);
              await inform({ tx: ctx.tx, jobs: services.jobs }, where, await adminsOf(ctx.tx, project.id), {
                kind: "certificate-ending",
                about: `mobile/${id}/${day}`,
                data: { kind, name, days: `${day}`, project: project.name },
                page: `/projects/${project.slug}/mobile?environment=${environment.slug}`,
              });
            }
          }
      });
    } catch (error) {
      // One project that cannot be read does not keep the news from the others.
      services.log.error("The signing files of a project could not be read", { project: where.projectId, error });
    }
  }
}
