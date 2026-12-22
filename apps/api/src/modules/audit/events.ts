import type { AnswerInput, contract, Query } from "@hirz/contracts";
import { auditEvents, auditWords, type Database, violated } from "@hirz/db";
import { and, desc, eq, gte, inArray, like, lt, lte, type SQL, sql } from "drizzle-orm";
import { isUuid } from "../../core/access";
import { Refusal } from "../../core/errors";

export type Event = AnswerInput<typeof contract.audit.list>["items"][number];
type Row = typeof auditEvents.$inferSelect;
export const showEvent = ({ actorKind, actorId, actorName, orgId: _, at, ...row }: Row): Event => ({
  ...row,
  at: at.toISOString(),
  actor: { kind: actorKind, id: actorId, name: actorName },
});

type Filter = Omit<Query<typeof contract.audit.list>, "limit">;
const plain = (text: string) => text.replace(/[\\%_]/g, "\\$&");
/** Ids begin with their time, so a time is also a place in the index. A day of room covers clocks that disagree. */
const idAt = (at: number) => {
  const hex = Math.max(0, at).toString(16).padStart(12, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-000000000000`;
};
const day = 86_400_000;

/**
 * One page, newest first. The organisation is named here and the policies of
 * the database are not used: with them PostgreSQL may not use the word index.
 */
export async function findEvents(system: Database, orgId: string, query: Filter, limit: number): Promise<Event[]> {
  if (query.after && !isUuid(query.after)) return [];
  const { search, actor, action, project, outcome, from, to, after } = query;
  const group = action?.endsWith("*") ? action.slice(0, -1) : undefined;
  const place = and(
    eq(auditEvents.orgId, orgId),
    after ? lt(auditEvents.id, after) : undefined,
    from ? gte(auditEvents.id, idAt(Date.parse(from) - day)) : undefined,
    to ? lt(auditEvents.id, idAt(Date.parse(to) + day)) : undefined,
  );
  const wanted = (more?: SQL) =>
    and(
      place,
      more,
      actor ? eq(auditEvents.actorId, actor) : undefined,
      group !== undefined ? like(auditEvents.action, `${plain(group)}%`) : undefined,
      action && group === undefined ? eq(auditEvents.action, action) : undefined,
      project ? eq(auditEvents.projectId, project) : undefined,
      outcome ? eq(auditEvents.outcome, outcome) : undefined,
      from ? gte(auditEvents.at, new Date(from)) : undefined,
      to ? lte(auditEvents.at, new Date(to)) : undefined,
    );
  const page = async (where: SQL | undefined) =>
    (await system.select().from(auditEvents).where(where).orderBy(desc(auditEvents.id)).limit(limit)).map(showEvent);
  if (!search) return page(wanted());

  // Common words are found among the newest events that fit the other filters. Only rare ones need the word index.
  const says = sql`${auditWords} ilike ${`%${plain(search)}%`}`;
  const newest = async (size: number) => {
    const some = system.select().from(auditEvents).where(wanted()).orderBy(desc(auditEvents.id)).limit(size);
    const rows = await system.select().from(some.as("audit_events")).where(says).orderBy(sql`id desc`).limit(limit);
    return rows.map(showEvent);
  };
  const near = await newest(look);
  if (near.length >= limit || !(await more(system, wanted(), look))) return near;
  // It turns up now and then, so a longer walk finds a page of it sooner than the index, which knows only three letters at a time.
  const enough = Math.ceil((1.5 * look * limit) / near.length);
  if (enough <= 25 * look) {
    const wider = await newest(enough);
    if (wider.length >= limit) return wider;
  }
  // Kept apart from the order and the limit, so the rarest filter leads and not the walk through all time.
  const ids = await system
    .transaction(async (tx) => {
      await tx.execute(sql`set local statement_timeout = '20s'`);
      const { rows } = await tx.execute<{ id: string }>(sql`
        with found as materialized (select id from audit_events where ${wanted(says)})
        select id from found order by id desc limit ${limit}`);
      return rows.map((row) => row.id);
    })
    .catch((error) => {
      if (violated(error)?.code !== "57014") throw error;
      throw new Refusal(
        "invalid_request",
        "This search has to look at too much. Type more letters or choose a period.",
      );
    });
  return ids.length ? page(inArray(auditEvents.id, ids)) : [];
}
const look = 20_000;
const more = async (system: Database, where: SQL | undefined, size: number) =>
  (
    await system
      .select({ id: auditEvents.id })
      .from(auditEvents)
      .where(where)
      .orderBy(desc(auditEvents.id))
      .offset(size)
      .limit(1)
  ).length > 0;

const columns = [
  "id",
  "at",
  "actor",
  "actorKind",
  "actorId",
  "onBehalfOf",
  "action",
  "outcome",
  "target",
  "projectId",
  "ip",
  "client",
  "requestId",
  "details",
];
/** A cell that starts like a formula would run in a spreadsheet, so it gets a mark in front. */
const cell = (value: unknown) => {
  const text =
    value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

/** Written page by page while it is read, so its size does not matter. */
export function exportEvents(system: Database, orgId: string, query: Filter & { format: "csv" | "jsonl" }): Response {
  const line = (event: Event) => {
    if (query.format === "jsonl") return JSON.stringify(event);
    const { actor, ...rest } = event;
    const flat: Record<string, unknown> = { ...rest, actor: actor.name, actorKind: actor.kind, actorId: actor.id };
    return columns.map((name) => cell(flat[name])).join(",");
  };
  // What is written after the start is not part of it, so an export of a busy log ends.
  let after: string | undefined = idAt(Date.now() + 1000);
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start: (to) => {
      if (query.format === "csv") to.enqueue(encoder.encode(`${columns.join(",")}\n`));
    },
    pull: async (to) => {
      const size = 1000;
      const events = await findEvents(system, orgId, { ...query, after }, size);
      if (events.length) to.enqueue(encoder.encode(`${events.map(line).join("\n")}\n`));
      after = events.at(-1)?.id;
      if (events.length < size) to.close();
    },
  });
  const name = `audit-${new Date().toISOString().slice(0, 10)}.${query.format}`;
  return new Response(stream, {
    headers: {
      "content-type": query.format === "csv" ? "text/csv; charset=utf-8" : "application/x-ndjson",
      "content-disposition": `attachment; filename="${name}"`,
    },
  });
}
