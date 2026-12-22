import { contract, type InsightPlace } from "@hirz/contracts";
import { fingerprint } from "@hirz/crypto";
import { sql } from "drizzle-orm";
import type { Api } from "../core/server";

/** Requests that hand values out are written to the audit log once values are asked for. */
const reading = Object.entries(contract.secrets).flatMap(([name, route]) =>
  "quiet" in route && route.quiet === "names-only" ? [`secrets.${name}`] : [],
);
const shown = 100;
type Row = {
  id: string;
  name: string;
  tags: string[];
  environment: string;
  path: string;
  changed_at: Date;
  read_at: Date | null;
  print: Buffer;
};

export function insightsModule(api: Api) {
  api.group("insights", contract.insights, {
    project: async (ctx, { query: { staleDays, days } }) => {
      const projectId = ctx.project.row.id;
      const { rows } = await ctx.tx.execute<Row>(sql`
        select s.id, s.name, s.tags, e.slug as environment, f.path, s.updated_at as changed_at, s.last_read_at as read_at, v.fingerprint as print
        from secrets s join folders f on f.id = s.folder_id join environments e on e.id = s.environment_id
          join secret_versions v on v.secret_id = s.id and v.version = s.version
        where s.project_id = ${projectId} and s.deleted_at is null and s.owner_id is null
        order by s.updated_at, s.id`);
      const mine = rows.filter((row) => ctx.project.can("secrets.list", row));
      const show = (row: Row): InsightPlace => ({
        id: row.id,
        name: row.name,
        environment: row.environment,
        path: row.path,
        changedAt: new Date(row.changed_at).toISOString(),
        readAt: row.read_at && new Date(row.read_at).toISOString(),
      });
      const some = (list: Row[]) => ({ count: list.length, items: list.slice(0, shown).map(show) });
      const edge = Date.now() - staleDays * 86_400_000;

      // That two values are the same says something about both, so it needs the right to read them.
      const empty = fingerprint((await ctx.project.keys()).fingerprintKey, "").toString("hex");
      const same = Map.groupBy(
        mine.filter((row) => ctx.project.can("secrets.read", row)),
        (row) => row.print.toString("hex"),
      );
      same.delete(empty);
      const repeated = [...same.values()].filter((group) => group.length > 1).sort((a, b) => b.length - a.length);

      const first = sql`(date_trunc('day', now() at time zone 'utc') - make_interval(days => ${days - 1})) at time zone 'utc'`;
      const reads = sql`outcome = 'allowed' and action in ${reading}`;
      const events = sql`from audit_events where project_id = ${projectId} and at >= ${first}`;
      const onDay = (column: string) => sql`to_char(${sql.raw(column)} at time zone 'utc', 'YYYY-MM-DD')`;
      const { rows: volume } = await ctx.tx.execute<{
        day: string;
        reads: number;
        changes: number;
        refused: number;
      }>(sql`
        with days as (select to_char(d, 'YYYY-MM-DD') as day from generate_series(${first} at time zone 'utc', now() at time zone 'utc', interval '1 day') d),
          seen as (select ${onDay("at")} as day, count(*) filter (where ${reads})::int as reads, count(*) filter (where outcome = 'refused')::int as refused ${events} group by 1),
          made as (select ${onDay("created_at")} as day, count(*)::int as changes from commits where project_id = ${projectId} and created_at >= ${first} group by 1)
        select days.day, coalesce(reads, 0) as reads, coalesce(changes, 0) as changes, coalesce(refused, 0) as refused
        from days left join seen on seen.day = days.day left join made on made.day = days.day order by 1`);
      const { rows: readers } = ctx.project.can("access.read")
        ? await ctx.tx.execute<{ kind: string; id: string; name: string; reads: number }>(sql`
            select actor_kind as kind, actor_id as id, (array_agg(actor_name order by id desc))[1] as name, count(*)::int as reads
            ${events} and ${reads} group by 1, 2 order by reads desc, 2 limit 10`)
        : { rows: [] };
      return {
        secrets: mine.length,
        stale: some(mine.filter((row) => new Date(row.changed_at).getTime() < edge)),
        neverRead: some(mine.filter((row) => !row.read_at)),
        repeated: {
          values: repeated.length,
          secrets: repeated.reduce((sum, group) => sum + group.length, 0),
          items: repeated.slice(0, shown).map((group) => group.map(show)),
        },
        volume,
        readers,
      };
    },
  });
}
