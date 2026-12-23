import { createHmac } from "node:crypto";
import { version } from "@hirz/config";
import {
  type Access,
  type Answer,
  type AnswerInput,
  type Body,
  contract,
  type Params,
  type Query,
  type Route,
  toOpenApi,
} from "@hirz/contracts";
import { sha256 } from "@hirz/crypto";
import { idempotencyKeys, inOrganization, serverEvents, type Transaction, violated, willPass } from "@hirz/db";
import type { Action } from "@hirz/permissions";
import { ProviderError } from "@hirz/providers";
import { callerAddress, inNetworks } from "@hirz/tunnel/network";
import { sql } from "drizzle-orm";
import { Hono, type Context as Http } from "hono";
import { bodyLimit } from "hono/body-limit";
import { routePath } from "hono/route";
import { z } from "zod";
import {
  allowed,
  byToken,
  type Caller,
  personById,
  projectContext,
  projectRules,
  refuse,
  type Standing,
  standing,
} from "./access";
import { record } from "./audit";
import { addressHeader } from "./auth";
import type { Actor, Context, Services } from "./context";
import { Refusal } from "./errors";
import { byActor, type Pending, storeEvents } from "./events";
import { Ready } from "./ready";
import { needServer } from "./server-people";

type Input<R extends Route> = { params: Params<R>; query: Query<R>; body: Body<R> };
export type Handler<R extends Route> = (ctx: Context, input: Input<R>) => Promise<AnswerInput<R> | Ready>;
/** A route that works before an organisation is chosen. It gets no tenant transaction. */
export type OpenContext = Omit<
  Context,
  "tx" | "org" | "emit" | "project" | "openProject" | "rulesIn" | "rules" | "can" | "need" | "actor"
> & {
  actor: Actor | null;
  orgId: string | null;
};
export type OpenHandler<R extends Route> = (ctx: OpenContext, input: Input<R>) => Promise<AnswerInput<R>>;

const needsRight = (access: Access): access is Action =>
  access !== "public" && access !== "signed-in" && access !== "server";

type Entry = {
  id: string;
  route: Route;
  handler: (ctx: any, input: any) => Promise<unknown>;
  open: boolean;
};
const isOpen = Symbol("open");
/** Where an agent repeats the code of a change its person agreed to. */
export const confirmHeader = "hirz-confirm";

/** Marks a handler that does its own checks, for sign-in, links and choosing an organisation. */
export const open = <R extends Route>(handler: OpenHandler<R>): Handler<R> =>
  Object.assign(handler, { [isOpen]: true as const }) as unknown as Handler<R>;

type Handlers<G extends Record<string, Route>> = { [K in keyof G]: Handler<G[K]> };

export type RequestInfo = { ip: string; id: string };
export type Vars = { Variables: { info: RequestInfo } };

export class Api {
  readonly entries = new Map<string, Entry>();
  readonly http = new Hono<Vars>();
  constructor(readonly services: Services) {
    this.http.use(async (c, next) => {
      const direct = (c.env as { requestIP?: (r: Request) => { address: string } | null } | undefined)?.requestIP?.(
        c.req.raw,
      )?.address;
      const ip = callerAddress(direct, c.req.header("x-forwarded-for") ?? null, services.settings.HIRZ_TRUSTED_PROXIES);
      const id = crypto.randomUUID();
      c.set("info", { ip, id });
      c.header("x-request-id", id);
      c.header("cache-control", "no-store");
      c.header("x-content-type-options", "nosniff");
      c.header("referrer-policy", "no-referrer");
      const started = performance.now();
      const { method } = c.req;
      await services.telemetry.span(
        "request",
        async (add) => {
          await next();
          add({ route: routePath(c, -1), status: c.res.status });
        },
        {
          metric: "hirz_request_seconds",
          labels: { method },
          attributes: { "request.id": id },
          parent: c.req.header("traceparent") ?? null,
          server: true,
        },
      );
      services.log.debug("Answered", {
        method: c.req.method,
        path: routePath(c),
        status: c.res.status,
        ms: Math.round(performance.now() - started),
        requestId: id,
      });
    });
    this.http.onError((error, c) => this.#failure(c as Http<Vars>, error));
    this.http.notFound((c) =>
      this.#failure(c as Http<Vars>, new Refusal("not_found", "There is nothing at this address.")),
    );
    const atMost = (maxSize: number) =>
      bodyLimit({
        maxSize,
        onError: () => {
          throw new Refusal("too_large", "The request is too large.");
        },
      });
    const [small, large] = [atMost(2_000_000), atMost(25_000_000)];
    // Much comes only from who has signed in. The other doors read what is sent before they know who sends it.
    this.http.use((c, next) => (/^\/v1\/(?!public\/)/.test(c.req.path) ? large : small)(c, next));
    this.http.on(["GET", "POST"], "/api/auth/*", (c) => {
      const headers = new Headers(c.req.raw.headers);
      headers.set(addressHeader, c.get("info").ip);
      return services.auth.handler(new Request(c.req.raw, { headers }));
    });
  }

  group<G extends Record<string, Route>>(name: string, routes: G, handlers: Handlers<G>) {
    for (const [key, route] of Object.entries(routes)) {
      const handler = handlers[key as keyof G] as unknown as Entry["handler"] & { [isOpen]?: true };
      const entry: Entry = { id: `${name}.${key}`, route, handler, open: !!handler[isOpen] };
      this.entries.set(entry.id, entry);
      this.http.on(route.method, route.path.replace(/\{(\w+)\}/g, ":$1"), async (c) => {
        // Reading a whole other tool takes longer than the server lets a silent connection live.
        if (route.slow) (c.env as Partial<Bun.Server<undefined>>).timeout?.(c.req.raw, 255);
        const caller = await this.caller(c.req.raw, c.get("info"));
        const text = route.body ? await c.req.text() : "";
        let body: unknown;
        try {
          body = text ? JSON.parse(text) : route.body ? {} : undefined;
        } catch {
          throw new Refusal("invalid_request", "The body is not valid JSON.");
        }
        const result = await this.run(entry, caller, {
          params: c.req.param() as Record<string, string>,
          query: c.req.query(),
          body,
          headers: c.req.raw.headers,
          info: c.get("info"),
        });
        if (result instanceof Response && result.body)
          return c.body(result.body, 200, Object.fromEntries(result.headers));
        const headers = c.req.raw.headers;
        const { etag } = (result ?? {}) as { etag?: unknown };
        if (typeof etag === "string") {
          c.header("etag", `"${etag}"`);
          if (headers.get("if-none-match") === `"${etag}"`) return c.body(null, 304);
        }
        if (result instanceof Ready) return c.body(result.text, 200, { "content-type": "application/json" });
        return c.json(result as object, route.status ?? 200);
      });
    }
    return this;
  }

  /** Who sent this request: a bearer token first, then the browser session. */
  async caller(request: Request, info: RequestInfo): Promise<{ actor: Actor; orgId: string | null } | null> {
    const { system, auth, settings } = this.services;
    const bearer = request.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (bearer) return byToken(system, bearer, info.ip);
    if (!request.headers.get("cookie")) return null;
    const found = await auth.api.getSession({ headers: request.headers });
    if (!found) return null;
    // A cookie travels with any request the browser makes; only our own pages may use it to change something.
    if (request.method !== "GET" && request.headers.get("origin") !== new URL(settings.HIRZ_URL).origin) {
      throw new Refusal("not_allowed", "This request did not come from the dashboard.");
    }
    const { user, session } = found;
    const actor: Actor = {
      kind: "user",
      principal: { kind: "user", id: user.id },
      id: user.id,
      name: user.name,
      email: user.email,
      // Somebody who came through single sign-on gave a second factor there, or their organisation does not ask for one.
      secondFactor: !!user.twoFactorEnabled || !!session.via,
      sessionId: session.id,
      ...(session.home && { home: session.home, guarded: !!user.twoFactorEnabled }),
      limits: null,
    };
    if (session.assuming) {
      const other = await personById(system, session.assuming);
      if (other)
        Object.assign(actor, {
          principal: { kind: "user", id: other.id },
          id: other.id,
          name: other.name,
          email: other.email,
          assumedBy: { id: user.id, name: user.name },
        });
    }
    return { actor, orgId: session.organizationId ?? null };
  }

  /** One request, from any door: HTTP or an agent's tool call. */
  async run(
    entry: Entry,
    caller: Caller | { actor: Actor; orgId: string | null } | null,
    raw: {
      params: Record<string, string>;
      query: unknown;
      body: unknown;
      headers: Headers;
      info: RequestInfo;
    },
  ): Promise<unknown> {
    const { route } = entry;
    const { services } = this;
    const { info, headers } = raw;
    if (!caller && route.access !== "public") throw new Refusal("not_signed_in", "Sign in first.");
    if (route.access === "server") await needServer(services, caller!.actor, route.method !== "GET");
    const input = {
      params: raw.params,
      query: parse(z.object(route.query ?? {}), raw.query, "query"),
      body: route.body && parse(route.body, raw.body, "body"),
    };
    if (caller?.actor.kind === "agent") this.#agentGate(entry, caller.actor, input, headers.get(confirmHeader));
    const after: (() => Promise<void> | void)[] = [];
    const notes: { target?: string; projectId?: string; details: Record<string, unknown> } = {
      details: {},
    };
    const base = {
      services,
      request: { id: info.id, ip: info.ip, client: headers.get("user-agent"), headers },
      note: ({ target, projectId, ...details }: { target?: string; projectId?: string } & Record<string, unknown>) => {
        if (target !== undefined) notes.target = target;
        if (projectId !== undefined) notes.projectId = projectId;
        Object.assign(notes.details, details);
      },
      after: (work: () => Promise<void> | void) => void after.push(work),
    };
    const finish = async (answer: unknown) => {
      for (const work of after) await work();
      return route.response.parse(answer);
    };
    if (entry.open) {
      const answer = await entry.handler(
        { ...base, actor: caller?.actor ?? null, orgId: caller?.orgId ?? null },
        input,
      );
      if (route.access === "server" && !route.quiet)
        await services.system.insert(serverEvents).values({
          actorId: caller!.actor.id,
          actorName: caller!.actor.name,
          action: entry.id,
          target: notes.target,
          details: notes.details,
          ip: info.ip,
        });
      return finish(answer);
    }

    const { actor, orgId } = caller!;
    if (!orgId) throw new Refusal("not_allowed", "Choose an organisation first.", { choose: "organization" });
    services.usage.add(orgId);
    const event = (outcome: "allowed" | "refused" | "failed", details: Record<string, unknown>) => ({
      orgId,
      actor,
      action: entry.id,
      outcome,
      target: notes.target ?? Object.values(raw.params).at(-1),
      projectId: notes.projectId,
      ip: info.ip,
      client: headers.get("user-agent"),
      requestId: info.id,
      details,
    });
    try {
      const answer = await inOrganization(services.app, orgId, async (tx) => {
        const own = await standing(tx, actor);
        if (!own)
          throw new Refusal("not_allowed", "You are not a member of this organisation.", {
            choose: "organization",
          });
        this.#door(own, actor, info.ip, entry);
        const pending: Pending[] = [];
        const ctx: Context = {
          ...base,
          emit: (kind, data) => void pending.push({ kind, data } as Pending),
          tx,
          actor,
          org: own.org,
          rules: own.rules,
          can: (action) => allowed(own.rules, actor.limits, action),
          need: (action) => ctx.can(action) || refuse(action),
          rulesIn: (id) => projectRules(tx, actor, own, id),
          openProject: (name, options) => projectContext(ctx, own, name, options),
          get project(): never {
            throw new Error(`${entry.id} has no project in its path.`);
          },
        };
        const { access } = route;
        if (raw.params.project !== undefined) {
          const project = await ctx.openProject(raw.params.project, {
            deleted: entry.id === "projects.restore",
          });
          Object.defineProperty(ctx, "project", { value: project });
          notes.projectId = project.row.id;
          if (needsRight(access)) project.need(access);
        } else if (needsRight(access)) ctx.need(access);
        const work = async () => {
          const result = await entry.handler(ctx, input);
          if (!route.quiet || (route.quiet === "names-only" && (input.query as { reveal?: boolean }).reveal))
            await record(tx, event("allowed", notes.details));
          if (pending.length) {
            const place = { orgId, projectId: ctx.project.row.id };
            await storeEvents({ tx, jobs: services.jobs }, place, byActor(actor), pending);
          }
          return result instanceof Ready ? result : route.response.parse(result);
        };
        const key = route.method === "GET" ? null : headers.get("idempotency-key");
        return key ? this.#once(tx, ctx, entry, key, input, work) : work();
      });
      for (const work of after) await work();
      return answer;
    } catch (error) {
      const refusal = asRefusal(error);
      // Written on its own: the transaction of the request is gone.
      await inOrganization(services.app, orgId, (tx) =>
        record(
          tx,
          event(refusal && refusal.status < 500 ? "refused" : "failed", {
            ...notes.details,
            reason: refusal?.code ?? "failed",
          }),
        ),
      ).catch((failure) => services.log.error("A refusal could not be written to the audit log", { error: failure }));
      throw error;
    }
  }

  /**
   * Agents pass here at every door, HTTP as well as tools. Some routes are not
   * for them. A big change answers with a code first, and runs only when the
   * same request comes again with it, so nothing big happens by one wrong step.
   */
  #agentGate({ id, route }: Entry, actor: Actor, input: object, given: string | null) {
    const { agent = "never" } = route;
    if (agent === "never") throw new Refusal("not_allowed", `Agents may not do this: ${route.summary}.`);
    if (agent !== "confirm") return;
    const codeAt = (step: number) =>
      createHmac("sha256", this.services.settings.HIRZ_SESSION_SECRET)
        .update(JSON.stringify(["confirm", actor.id, id, input, Math.floor(Date.now() / 600_000) + step]))
        .digest("hex")
        .slice(0, 12);
    if (given && [0, -1].some((step) => sha256(given) === sha256(codeAt(step)))) return;
    throw new Refusal("confirmation_needed", `Ask your person first: ${route.summary}?`, { confirm: codeAt(0) });
  }

  #door(own: Standing, actor: Actor, ip: string, entry: Entry) {
    const networks = own.org.settings.allowedNetworks;
    if (networks?.length && !inNetworks(ip, networks)) {
      throw new Refusal("network_not_allowed", "This organisation does not allow your network.");
    }
    if (vouchedElsewhere(actor, own.org) && (actor.guarded || own.org.settings.requireSecondFactor)) {
      throw new Refusal(
        "not_allowed",
        "Another organisation let you in, without your second factor. Sign in with your own password to work here.",
        { choose: "organization" },
      );
    }
    if (own.org.settings.requireSecondFactor && actor.secondFactor === false && entry.id !== "organizations.session") {
      throw new Refusal("second_factor_needed", "This organisation asks for a second factor. Set one up first.");
    }
  }

  /** The same key gives the same answer. A second request waits for the first one to end. */
  async #once(tx: Transaction, ctx: Context, entry: Entry, key: string, input: unknown, work: () => Promise<unknown>) {
    if (key.length > 200) throw new Refusal("invalid_request", "The idempotency key is too long.");
    const { keys } = this.services;
    const actorId = ctx.actor.id;
    const requestHash = sha256(JSON.stringify([entry.id, input]));
    const place = { use: "idempotency", actor: actorId, key };
    const claimed = await tx
      .insert(idempotencyKeys)
      .values({ orgId: ctx.org.id, actorId, key, requestHash })
      .onConflictDoNothing();
    if (!claimed.rowCount) {
      const [first] = await tx
        .select()
        .from(idempotencyKeys)
        .where(sql`${idempotencyKeys.actorId} = ${actorId} and ${idempotencyKeys.key} = ${key}`);
      if (!first?.response || first.requestHash !== requestHash) {
        throw new Refusal("key_reused", "This idempotency key was used for a different request.");
      }
      return JSON.parse((await keys.openFor(tx, ctx.org.id, first.response, place)).toString());
    }
    const answer = await work();
    const response = await keys.sealFor(tx, ctx.org.id, JSON.stringify(answer), place);
    await tx
      .update(idempotencyKeys)
      .set({ response, status: entry.route.status ?? 200 })
      .where(sql`${idempotencyKeys.actorId} = ${actorId} and ${idempotencyKeys.key} = ${key}`);
    return answer;
  }

  #failure(c: Http<Vars>, error: unknown) {
    const requestId = c.get("info")?.id ?? crypto.randomUUID();
    const refusal = asRefusal(error);
    if (!refusal || refusal.code === "unavailable")
      this.services.log.error("A request failed", { requestId, path: routePath(c), error });
    for (const [name, value] of Object.entries(refusal?.headers ?? {})) c.header(name, value);
    const body = refusal
      ? {
          code: refusal.code,
          message: refusal.message,
          ...(refusal.details && { details: refusal.details }),
          requestId,
        }
      : {
          code: "failed",
          message: "Something went wrong on our side. Nothing was changed.",
          requestId,
        };
    return c.json({ error: body }, (refusal?.status ?? 500) as 500);
  }

  openApi = () => toOpenApi(contract, version);
}

/** A parent organisation speaks for its sub-organisations too. */
const vouchedElsewhere = ({ home }: Actor, { id, parentId }: Standing["org"]) =>
  home !== undefined && home !== id && home !== parentId;

function parse(schema: z.ZodType, value: unknown, where: string) {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  // Which field and why, never what was sent: it may be a secret.
  throw new Refusal("invalid_request", "The request is not complete or not valid.", {
    problems: result.error.issues
      .slice(0, 20)
      .map((issue) => ({ field: [where, ...issue.path].join("."), problem: issue.message })),
  });
}

function asRefusal(error: unknown): Refusal | undefined {
  if (error instanceof Refusal) return error;
  if (error instanceof ProviderError)
    return new Refusal("provider_failed", error.message, { provider: error.provider, code: error.code });
  if (willPass(error))
    return new Refusal("unavailable", "The database is busy or away for a moment. Try again.", undefined, {
      "retry-after": "1",
    });
  const broken = violated(error);
  if (broken?.code === "23505") return new Refusal("already_exists", "This already exists.");
  if (broken?.code === "23503" || broken?.code === "23001")
    return new Refusal("in_use", "This is still in use, or what it points to is gone.");
  if (broken?.code === "23514" || broken?.code === "22P02")
    return new Refusal("invalid_request", "The request is not valid.");
}

export type { Answer };
