import { clientKinds } from "@hirz/contracts";
import { certificateAuthorities, certificates } from "@hirz/db";
import { type SQL, sql } from "drizzle-orm";
import type { Services } from "../../core/context";
import { storeEvents } from "../../core/events";
import { adminsOf, inform } from "../notices";

const by = { kind: "system", id: "certificates", name: "Hirz" };
/** A new root has to reach every computer first, so people hear about it long before. */
const authorityDays = [365, 180, 90, 30, 14, 7, 1];
/** More than this at once is one notice about all of them. */
const apart = 5;

type Ending = {
  id: string;
  orgId: string;
  projectId: string;
  name: string;
  names: string[];
  version: number;
  endsAt: Date;
  owner: string | null;
  days: number;
  project: string;
  slug: string;
};
/**
 * Which of the days somebody is told at now. Days that are most of a short life
 * are left out: a certificate for ten days would begin with an alarm. What has
 * none left is told once in its last part, and at the end everybody is told.
 */
const step = (chosen: SQL, share: SQL) => sql`case
  when a.ends_at <= now() then 0
  when life.days * ${share} > coalesce((select min(d) from unnest(${chosen}) d), 100000)
    then (select min(d) from unnest(${chosen}) d where d < life.days * ${share} and d >= life.left)
  when cardinality(${chosen}) > 0 and life.left <= life.days * ${share} then 1 end`;

/**
 * Tells about everything that ends. The day is written down in the transaction
 * that stores the notices, so two workers and a restart cannot tell it twice.
 */
export async function tellEndings({ system, jobs }: Services) {
  await system.transaction(async (tx) => {
    const { rows: ending } = await tx.execute<Ending>(sql`
      with due as (
        select a.id, told.days, p.name as project, p.slug
        from ${certificates} a
        join projects p on p.id = a.project_id and p.deleted_at is null
        join organizations o on o.id = a.org_id and o.state <> 'closed'
        cross join lateral (select extract(epoch from a.ends_at - a.starts_at) / 86400 as days,
          extract(epoch from a.ends_at - now()) / 86400 as left) life
        cross join lateral (select ${step(
          sql`p.certificate_alerts`,
          sql`case when a.renew_days is not null or a.via = any(${sql.param([...clientKinds, "found"])}::text[]) then 1 / 3.0 else 1 / 2.0 end`,
        )} as days) told
        where a.state = 'on' and a.ends_at < now() + interval '400 days' and coalesce(a.told_days, 100000) > told.days
          -- What renews itself is nobody's work until it goes wrong.
          and (told.days = 0 or a.renew_days is null or a.failures > 0 or a.next_try_at is null)
          -- One that is on its way from an authority of others gets a day.
          and (told.days = 0 or not exists (select from certificate_versions v where v.certificate_id = a.id
            and v.certificate is null and v.failed_at is null and v.created_at > now() - interval '1 day'))
          -- A program that began anew has another certificate for the same names.
          and not exists (select from certificate_orders mine
            join certificate_orders other on other.client_id = mine.client_id and other.certificate_id <> a.id
            join certificates newer on newer.id = other.certificate_id and newer.state = 'on' and newer.ends_at > a.ends_at
            where mine.certificate_id = a.id and newer.names @> a.names and a.names <> '{}')
        order by a.ends_at limit 1000 for update of a skip locked
      )
      update ${certificates} c set told_days = due.days from due where c.id = due.id
      returning c.id, c.org_id as "orgId", c.project_id as "projectId", c.name, c.names, c.version, c.ends_at as "endsAt",
        case c.owner_kind when 'user' then c.owner_id end as owner, due.days, due.project, due.slug`);
    const { rows: authorities } = await tx.execute<Ending>(sql`
      with due as (
        select c.id, a.version, a.ends_at, told.days, p.name as project, p.slug
        from ${certificateAuthorities} c
        join certificate_authority_versions a on a.authority_id = c.id and a.version = c.version
        join projects p on p.id = c.project_id and p.deleted_at is null
        join organizations o on o.id = c.org_id and o.state <> 'closed'
        cross join lateral (select extract(epoch from a.ends_at - a.starts_at) / 86400 as days,
          extract(epoch from a.ends_at - now()) / 86400 as left) life
        cross join lateral (select ${step(sql`${sql.param(authorityDays)}::int[]`, sql`0.5`)} as days) told
        where c.state = 'on' and a.revoked_at is null and coalesce(c.told_days, 100000) > told.days
          and (told.days = 0 or c.next_renewal_at is null or c.problem is not null)
        order by a.ends_at limit 1000 for update of c skip locked
      )
      update ${certificateAuthorities} c set told_days = due.days from due where c.id = due.id
      returning c.id, c.org_id as "orgId", c.project_id as "projectId", c.name, '{}'::text[] as names, due.version,
        due.ends_at as "endsAt", null as owner, due.days, due.project, due.slug`);

    const told = (kind: "certificate" | "authority", all: Ending[]) => {
      const projects = Map.groupBy(all, ({ projectId }) => projectId);
      return [...projects.values()].map(async (rows) => {
        const { orgId, projectId, project, slug } = rows[0]!;
        const place = { orgId, projectId };
        const admins = await adminsOf(tx, projectId);
        const page = `/projects/${slug}/certificates${kind === "authority" ? "?view=authorities" : ""}`;
        const about = ({ id, version, days }: Ending) => `${id}/${version}/${days}`;
        const people = Map.groupBy(
          rows.flatMap((row) =>
            [...new Set([...admins, ...(row.owner ? [row.owner] : [])])].map((id) => ({ id, row })),
          ),
          ({ id }) => id,
        );
        for (const [person, given] of people) {
          const mine = given.map(({ row }) => row);
          if (mine.length > apart)
            await inform({ tx, jobs }, place, [person], {
              kind: "certificate-ending",
              about: new Bun.CryptoHasher("sha256").update(mine.map(about).sort().join()).digest("hex"),
              data: { kind: "many", count: `${mine.length}`, project },
              page,
            });
          else
            for (const row of mine)
              await inform({ tx, jobs }, place, [person], {
                kind: "certificate-ending",
                about: about(row),
                data: { kind, name: row.name, days: `${row.days}`, project },
                page,
              });
        }
        await storeEvents(
          { tx, jobs },
          place,
          by,
          rows.map(({ id, name, names, version, endsAt, days }) => {
            const data = { id, name, version, endsAt: new Date(endsAt).toISOString(), days };
            return kind === "authority"
              ? { kind: "authority.ending" as const, data }
              : { kind: "certificate.ending" as const, data: { ...data, names } };
          }),
        );
      });
    };
    for (const work of [...told("certificate", ending), ...told("authority", authorities)]) await work;
  });
}
