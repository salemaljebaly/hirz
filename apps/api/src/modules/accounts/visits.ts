import { describedText, type Judge, refusal, type Track } from "@hirz/broker";
import type { AccountKind, AccountSessionEnd } from "@hirz/contracts";
import { hashToken } from "@hirz/crypto";
import { accountSessionParts, accountSessions, inOrganization, logins } from "@hirz/db";
import { and, eq, gt, inArray, or, sql } from "drizzle-orm";
import { needNetwork, needOpen } from "../../core/access";
import { asSystem } from "../../core/as-system";
import type { Context, Services } from "../../core/context";
import { Refusal } from "../../core/errors";
import { wayOf } from "../../core/way";
import { type Book, type Desk, isRequests, type Road, requests } from "./doors";
import { aboutSession, endFromHere, overdue, whyOverdue } from "./ends";
import { actorOf, type Login, type Opened, openFor, rulesOf, type SessionRow, shapeOf, stillMay } from "./open";
import { Tape } from "./tape";

const over = () => new Refusal("not_signed_in", "This session has ended.");
export const partPlace = (session: string, number: number) => ({ "session-part": session, number });
type Caller = { ip: string; client: string | null };

/** One session that runs here, with everybody who is connected through this process. */
export class Visit implements Book {
  readonly #stops = new Set<() => void>();
  readonly tape: Tape;
  readonly kind: AccountKind;
  readonly #rules;
  ended: AccountSessionEnd | undefined;
  lookedAt = Date.now();
  #desk: Promise<Desk> | undefined;
  #told = 0;
  constructor(
    private readonly services: Services,
    readonly row: SessionRow,
    readonly login: Login,
    readonly road: Road,
    private readonly caller: Caller,
  ) {
    this.kind = row.kind as AccountKind;
    this.#rules = rulesOf(row);
    this.tape = new Tape(
      row.startedAt,
      (packed, about) => this.#store(packed, about),
      (error) => {
        services.log.error("A session could not be recorded and ends", { session: row.id, error });
        this.end("failed");
        endFromHere(services, row, "failed").catch(() => undefined);
      },
    );
  }
  get endsAt() {
    return this.row.endsAt;
  }
  get busy() {
    return this.#stops.size > 0;
  }
  get rules() {
    return this.#rules;
  }

  /** The number of a part is sealed with it, so nobody can leave one out or put one elsewhere. */
  async #store(packed: Buffer, about: Parameters<ConstructorParameters<typeof Tape>[1]>[1]) {
    const { services, row } = this;
    const full = await inOrganization(services.app, row.orgId, async (tx) => {
      const [now] = await tx
        .update(accountSessions)
        .set({
          parts: sql`${accountSessions.parts} + 1`,
          bytes: sql`${accountSessions.bytes} + ${about.bytes}`,
          commands: sql`${accountSessions.commands} + ${about.commands}`,
          refused: sql`${accountSessions.refused} + ${about.refused}`,
          ...(about.busy && { usedAt: sql`now()` }),
        })
        .where(
          and(
            eq(accountSessions.id, row.id),
            // What was said just before the end belongs to it.
            or(eq(accountSessions.state, "active"), gt(accountSessions.endedAt, sql`now() - interval '30 seconds'`)),
          ),
        )
        .returning({ number: accountSessions.parts, bytes: accountSessions.bytes });
      if (!now) return false;
      const keys = await services.keys.project(tx, row.orgId, row.projectId);
      const sealed = keys.seal(packed, partPlace(row.id, now.number));
      await tx.insert(accountSessionParts).values({ orgId: row.orgId, sessionId: row.id, number: now.number, sealed });
      return now.bytes > this.#rules.largest * 1024 * 1024;
    });
    if (full && !this.ended) {
      this.end("full");
      await endFromHere(services, row, "full");
    }
  }

  /** The transaction in which a credential is read, in the name of whoever has the session. */
  as<T>(work: (ctx: Context) => Promise<T>) {
    const { services, row, caller } = this;
    const who = { id: row.id, name: row.accountName, ip: caller.ip, client: caller.client ?? "" };
    return asSystem(services, row, who, (ctx) => work({ ...ctx, actor: actorOf(row) }));
  }
  async open(): Promise<Opened> {
    if (this.ended) throw over();
    const opened = await this.as(async (ctx) => {
      if (!(await stillMay(ctx, this.row))) throw over();
      return openFor(ctx, this.login, this.row);
    });
    if (!opened) throw over();
    return opened;
  }

  async begin() {
    if (this.ended) throw over();
    const [now] = await this.services.system
      .update(accountSessions)
      .set({ streams: sql`${accountSessions.streams} + 1` })
      .where(and(eq(accountSessions.id, this.row.id), eq(accountSessions.state, "active")))
      .returning({ number: accountSessions.streams });
    if (!now) throw over();
    const track: Track = (kind, data) => this.tape.put(now.number, kind, data);
    return { track, judge: this.#judge(track) };
  }
  #judge(track: Track): Judge {
    return (command) => {
      void track("command", command);
      const shape = shapeOf(this.kind);
      const said = this.kind === "mongodb" && command.startsWith("{") ? describedText(command) : command;
      const why = shape === "screen" ? undefined : refusal(this.#rules, shape, said);
      if (why) {
        void track("refused", why);
        this.#tell(command);
      }
      return why;
    };
  }
  /** A program may try the same a thousand times. One word about it every ten seconds is enough. */
  #tell(command: string) {
    if (Date.now() - this.#told < 10_000) return;
    this.#told = Date.now();
    this.as(async (ctx) =>
      ctx.emit("session.refused", { ...aboutSession(this.row), command: command.slice(0, 200) }),
    ).catch(() => undefined);
  }

  hold(stop: () => void) {
    if (this.ended) stop();
    this.#stops.add(stop);
    return () => void this.#stops.delete(stop);
  }
  /** The proxy of a session that speaks HTTP. All its connections share it. */
  desk(): Promise<Desk> {
    if (!isRequests(this.kind)) throw new Refusal("invalid_request", "This account does not speak HTTP.");
    this.#desk ??= requests(this, this.road, this.kind, (text) => this.services.log.info(text)).catch((error) => {
      this.#desk = undefined;
      throw error;
    });
    return this.#desk;
  }
  /** Everybody is cut off here and now. What they did until then is stored. */
  end(why: AccountSessionEnd) {
    if (this.ended) return;
    this.ended = why;
    for (const stop of [...this.#stops]) stop();
    this.#stops.clear();
    void this.tape.flush();
  }
}

const seconds = 1000;
/** All sessions that run in this process. */
export class Visits {
  readonly #all = new Map<string, Visit>();
  #timer: Timer | undefined;
  constructor(private readonly services: Services) {
    services.closing.push(async () => {
      clearTimeout(this.#timer);
      const all = [...this.#all.values()];
      for (const one of all) one.end("closed");
      await Promise.all(all.map(({ tape }) => tape.flush()));
      this.#all.clear();
    });
  }

  /** The session of a token. */
  async enter(token: string, caller: Caller): Promise<Visit> {
    const { services } = this;
    const [found] = await services.system
      .select({ row: accountSessions, login: logins })
      .from(accountSessions)
      .innerJoin(logins, eq(logins.id, accountSessions.accountId))
      .where(
        and(
          eq(accountSessions.tokenHash, hashToken(token)),
          eq(accountSessions.state, "active"),
          gt(accountSessions.endsAt, sql`now()`),
        ),
      );
    if (!found) throw over();
    return this.visit(found.row, found.login, caller);
  }
  async visit(row: SessionRow, login: Login, caller: Caller): Promise<Visit> {
    const { services } = this;
    // Each connection is asked about, because the next one may come from another network.
    const made = this.#all.get(row.id) ?? new Visit(services, row, login, await wayOf(services, login), caller);
    const allowed = await made.as(async (ctx) => {
      needOpen(ctx.org);
      needNetwork(ctx.org, caller.ip);
      return stillMay(ctx, row);
    });
    if (!allowed) throw over();
    // Somebody else may have come in the meantime.
    const first = this.#all.get(row.id) ?? made;
    this.#all.set(row.id, first);
    this.#timer ??= setTimeout(() => void this.#look(), seconds);
    return first;
  }
  end(ids: string[], why: AccountSessionEnd) {
    for (const id of ids) {
      this.#all.get(id)?.end(why);
      this.#all.delete(id);
    }
  }

  /** Once a second: whoever was stopped is cut off, wherever somebody did it. */
  async #look() {
    const { system, log } = this.services;
    try {
      const ids = [...this.#all.keys()];
      const rows = ids.length
        ? await system
            .select({ row: accountSessions, late: sql<boolean>`${overdue}` })
            .from(accountSessions)
            .where(inArray(accountSessions.id, ids))
        : [];
      const now = new Map(rows.map((one) => [one.row.id, one]));
      for (const [id, visit] of this.#all) {
        const found = now.get(id);
        if (!found || found.row.state === "ended") {
          this.end([id], (found?.row.endedWhy as AccountSessionEnd) ?? "stopped");
        } else if (found.late) {
          visit.end(whyOverdue(found.row));
          await endFromHere(this.services, found.row, whyOverdue(found.row));
        } else if (Date.now() - visit.lookedAt > 10 * seconds) {
          visit.lookedAt = Date.now();
          if ((await visit.as((ctx) => stillMay(ctx, found.row))) !== true) {
            visit.end("rights");
            await endFromHere(this.services, found.row, "rights");
          } else if (!visit.busy) this.#all.delete(id);
        }
      }
    } catch (error) {
      // What passes cannot be stored either then, and the tape ends the session when that lasts.
      log.error("The sessions could not be looked after", { error });
    }
    this.#timer = this.#all.size ? setTimeout(() => void this.#look(), seconds) : undefined;
  }
}
const known = new WeakMap<Services["closing"], Visits>();
export function visitsOf(services: Services): Visits {
  const found = known.get(services.closing) ?? new Visits(services);
  known.set(services.closing, found);
  return found;
}
