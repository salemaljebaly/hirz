import { inOrganization, tokens } from "@hirz/db";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import { parentsLive, projectContext, standing } from "../../core/access";
import type { Context, Services } from "../../core/context";
import { Refusal } from "../../core/errors";
import type { Live } from "./live";
import { eventsAfter, type Filter, forgotten, lastEvent, type Shown, showEvent, visible, wanted } from "./read";

/** Then the other side connects again, with everything about it checked from the start. */
const longest = 15 * 60_000;
const beat = 20_000;
const most = 20;
const open = new Map<string, number>();

async function stillSignedIn({ system }: Services, { tokenId, sessionId }: Context["actor"]) {
  if (tokenId) {
    const ended = or(isNull(tokens.expiresAt), gt(tokens.expiresAt, sql`now()`));
    return !!(await system.$count(tokens, and(eq(tokens.id, tokenId), isNull(tokens.revokedAt), ended, parentsLive)));
  }
  const { rows } = await system.execute(
    sql`select from auth."session" where id::text = ${sessionId ?? ""} and "expiresAt" > now()`,
  );
  return rows.length > 0;
}

const encode = (event: Shown) => `id: ${event.id}\nevent: ${event.kind}\ndata: ${JSON.stringify(event)}\n\n`;

/** Server-sent events. What somebody may see is worked out again before each piece. */
export async function streamEvents(ctx: Context, live: Live, filter: Filter, from: string | undefined) {
  const { services, actor, org } = ctx;
  const projectId = ctx.project.row.id;
  const count = open.get(actor.id) ?? 0;
  if (count >= most) throw new Refusal("too_many_requests", `${most} streams are open already.`);
  if (from !== undefined && !/^\d{1,15}$/.test(from))
    throw new Refusal("invalid_request", "The last event id is a number.");
  let position = from === undefined ? await lastEvent(ctx.tx, projectId) : Number(from);

  let wake = () => {};
  let woken = false;
  let ended = false;
  const ring = () => {
    woken = true;
    wake();
  };
  const read = async (): Promise<string | undefined> => {
    if (!(await stillSignedIn(services, actor))) return;
    return inOrganization(services.app, org.id, async (tx) => {
      const own = await standing(tx, actor);
      const project =
        own && (await projectContext({ tx, actor, services, org }, own, projectId).catch(() => undefined));
      if (!project) return;
      let text = "";
      const missed = await forgotten(tx, projectId);
      if (position < missed) {
        const { row } = project;
        const lost = {
          number: missed,
          kind: "events.lost",
          at: new Date(),
          by: { kind: "system", id: "", name: "Hirz" },
        };
        text += encode(showEvent({ ...lost, orgId: org.id, projectId, data: { after: position, until: missed } }, row));
        position = missed;
      }
      const rows = await eventsAfter(tx, projectId, position, 200);
      for (const row of rows) {
        const mine = visible(row, project, actor.principal.id);
        const event = mine && wanted(mine, filter);
        if (event) text += encode(showEvent(event, project.row));
      }
      position = rows.at(-1)?.number ?? position;
      if (rows.length === 200) woken = true;
      return text;
    });
  };
  const body = new ReadableStream<Uint8Array>({
    async start(out) {
      open.set(actor.id, count + 1);
      const until = Date.now() + longest;
      const bytes = new TextEncoder();
      const leave = await live.watch(projectId, ring);
      try {
        // An id without data is remembered by the client, so also one that has seen no event yet can go on from here.
        out.enqueue(bytes.encode(`retry: 2000\nid: ${position}\n\n`));
        while (!ended && Date.now() < until) {
          woken = false;
          const text = await read();
          if (text === undefined || ended) break;
          out.enqueue(bytes.encode(text || `id: ${position}\n\n`));
          if (woken) continue;
          await new Promise<void>((done) => {
            const timer = setTimeout(done, beat);
            wake = () => {
              clearTimeout(timer);
              done();
            };
            if (woken || ended) wake();
          });
          await live.ready();
        }
      } catch (error) {
        if (!ended) services.log.warn("A stream of events ended early", { error });
      } finally {
        leave();
        const left = (open.get(actor.id) ?? 1) - 1;
        if (left > 0) open.set(actor.id, left);
        else open.delete(actor.id);
        if (!ended) out.close();
      }
    },
    cancel() {
      ended = true;
      wake();
    },
  });
  return new Response(body, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" },
  });
}
