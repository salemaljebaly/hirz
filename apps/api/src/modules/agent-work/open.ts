import type { AgentServiceKind, Body, contract, OpenService, OpenSession, Source } from "@hirz/contracts";
import { agentBundleServices, agentBundles, agentServices, agentSessions, leases, type Transaction } from "@hirz/db";
import { ProviderError } from "@hirz/providers";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { standing } from "../../core/access";
import { asSystem } from "../../core/as-system";
import { record } from "../../core/audit";
import type { Actor, Context, Services } from "../../core/context";
import { Refusal } from "../../core/errors";
import { patient } from "../connections";
import { hiddenOf, issueLease } from "../dynamic/engine";
import { environmentOf } from "../secrets/places";
import { isMember, type SessionRow } from "./sessions";
import { dynamicNamed, readerFor, type ServiceRow, type Settings, settingsOf } from "./sources";

type Ask = NonNullable<Body<typeof contract.agentServices.create>["ask"]>;
type Hook = NonNullable<Body<typeof contract.agentServices.create>["hook"]>;
/** Credentials that were made for one session, by the name of the dynamic secret. */
type Held = Record<string, { lease: string; from: number; until: number; fields: Record<string, string> }>;
const over = () => new Refusal("not_signed_in", "This session has ended.");
const place = (id: string) => ({ "agent-session": id });

/** A session is an agent of its person or machine, so whatever is done for it is written down like that. */
export const actorOf = ({ token, id, name }: SessionRow, holder: string): Actor => ({
  kind: "agent",
  principal: { kind: token.principalKind, id: token.principalId },
  id,
  name: `${name} (${holder})`,
  email: null,
  secondFactor: null,
  tokenId: id,
  limits: null,
});

/** What everybody may see of a service: where it is, without what opens it. */
export function placeOf(
  kind: AgentServiceKind,
  settings: unknown,
): { hosts: string[]; path: string; host: string; port: number } {
  if (kind === "http") return { hosts: settingsOf(kind, settings).hosts, path: "", host: "", port: 0 };
  if (kind === "mcp") {
    const url = new URL(settingsOf(kind, settings).url);
    const plain = url.protocol === "http:";
    return { hosts: [`${plain ? "http://" : ""}${url.host}`], path: url.pathname, host: "", port: 0 };
  }
  const { host, port } = settingsOf(kind, settings);
  return { hosts: [], path: "", host, port };
}

type Look = (source: Source) => Promise<string>;
type Ready = Pick<OpenService, "http" | "socket" | "hide">;
async function ready(kind: AgentServiceKind, settings: unknown, look: Look): Promise<Ready> {
  const hide: string[] = [];
  /** A text is no secret. What comes from a source is, unless it only says who. */
  const read = async (from: string | Source, open = false) => {
    if (typeof from === "string") return from;
    const value = await look(from);
    if (!open) hide.push(value);
    return value;
  };
  const maybe = async (from: Source | undefined) => (from ? await read(from) : null);
  if (kind !== "http" && kind !== "mcp") {
    const own = settingsOf(kind, settings);
    const ssh = kind === "ssh" ? (own as Settings<"ssh">) : null;
    const base = ssh ? null : (own as Settings<"postgresql">);
    return {
      hide,
      http: null,
      socket: {
        ...{ host: own.host, port: own.port, tls: base?.tls === "on", ca: base?.ca ?? null },
        database: kind === "redis" ? "" : (base?.database ?? ""),
        username: await read(own.username, true),
        password: await maybe(own.password),
        privateKey: await maybe(ssh?.privateKey),
        hostKey: ssh?.hostKey ?? null,
      },
    };
  }
  const own = settingsOf(kind, settings);
  const api = kind === "http" ? (own as Settings<"http">) : null;
  const { credential } = own as Settings<"http">;
  const headers: { name: string; value: string }[] = [];
  let aws: NonNullable<OpenService["http"]>["aws"] = null;
  if (credential.type === "bearer")
    headers.push({
      name: credential.header,
      value: `${credential.prefix && `${credential.prefix} `}${await read(credential.value)}`,
    });
  if (credential.type === "basic") {
    const both = `${await read(credential.username, true)}:${await read(credential.password)}`;
    headers.push({ name: "Authorization", value: `Basic ${Buffer.from(both).toString("base64")}` });
  }
  if (credential.type === "aws")
    aws = {
      keyId: await read(credential.keyId, true),
      secretKey: await read(credential.secretKey),
      sessionToken: await maybe(credential.sessionToken),
    };
  for (const { name, value } of own.headers) headers.push({ name, value: await read(value) });
  // A line break would make two headers out of one.
  const broken = headers.find(({ value }) => /[\r\n\0]/.test(value));
  if (broken) throw new Refusal("invalid_request", `The value for ${broken.name} has more than one line.`);
  const replace = [];
  for (const one of api?.replace ?? []) replace.push({ ...one, value: await read(one.value) });
  const { hosts, path } = placeOf(kind, settings);
  return {
    hide,
    socket: null,
    http: {
      ...{ hosts, headers, aws, replace },
      methods: api?.methods ?? [],
      paths: api?.paths ?? [path],
      tools: kind === "mcp" ? (own as Settings<"mcp">).tools : [],
      ca: own.ca ?? null,
    },
  };
}

export const revisionOf = (bundle: { revision: number }) => String(bundle.revision);

/** Everything a proxy needs to know about one session, read as it is now. */
export async function openSession(
  services: Services,
  session: SessionRow,
  request: { ip: string; client: string | null; id: string },
): Promise<OpenSession> {
  const { orgId, projectId, token } = session;
  const principal = { kind: token.principalKind, id: token.principalId };
  const answer = await asSystem(services, { orgId, projectId }, { id: session.id, name: session.name }, async (ctx) => {
    const { tx } = ctx;
    const holder = actorOf(session, "");
    const own = await standing(tx, holder);
    const [bundle] = session.bundleId
      ? await tx.select().from(agentBundles).where(eq(agentBundles.id, session.bundleId))
      : [];
    if (!own || !bundle || !(await isMember(tx, bundle.id, principal))) throw over();
    const [person] = await names(tx, principal);
    const agent: Context = { ...ctx, actor: actorOf(session, person?.name ?? "") };
    const rows = await tx
      .select({ row: agentServices })
      .from(agentBundleServices)
      .innerJoin(agentServices, eq(agentServices.id, agentBundleServices.serviceId))
      .where(
        and(
          eq(agentBundleServices.bundleId, bundle.id),
          session.services
            ? session.services.length
              ? inArray(agentServices.id, session.services)
              : sql`false`
            : undefined,
        ),
      )
      .orderBy(asc(agentServices.name));
    const held = await heldFor(agent, session);
    const all: OpenService[] = [];
    for (const { row } of rows) all.push(await openOne(agent, row, held));
    await held.keep();
    if (!session.seenAt || Date.now() - session.seenAt.getTime() > 20_000)
      await tx.update(agentSessions).set({ seenAt: new Date() }).where(eq(agentSessions.id, session.id));
    if (!session.seenAt)
      await record(tx, {
        ...{ orgId, projectId, actor: agent.actor, action: "broker.open", outcome: "allowed", target: bundle.name },
        ...{ ip: request.ip, client: request.client, requestId: request.id },
        details: { session: session.id, services: all.map(({ name }) => name) },
      });
    return {
      ...{ id: session.id, name: session.name },
      holder: { ...principal, name: person?.name ?? "" },
      revision: revisionOf(bundle),
      expiresAt: session.expiresAt.toISOString(),
      elsewhere: bundle.elsewhere,
      hosts: bundle.hosts,
      services: all,
    };
  });
  if (!answer) throw over();
  return answer;
}

const names = async (tx: Transaction, { kind, id }: Actor["principal"]) =>
  (
    await tx.execute<{ name: string }>(
      kind === "user"
        ? sql`select name from auth."user" where id::text = ${id}`
        : sql`select name from machines where id::text = ${id}`,
    )
  ).rows;

async function openOne(ctx: Context, row: ServiceRow, held: Awaited<ReturnType<typeof heldFor>>): Promise<OpenService> {
  const { principal } = ctx.actor;
  // A value of one's own counts for one's own agent.
  const asPerson: Context =
    principal.kind === "user" ? { ...ctx, actor: { ...ctx.actor, kind: "user", id: principal.id } } : ctx;
  const reader = readerFor(asPerson, row.reads);
  const kind = row.kind as AgentServiceKind;
  const look: Look = async (source) => {
    if ("dynamic" in source) return held.part(source.dynamic, source.part, row.reads);
    const environment = await environmentOf(ctx, source.environment);
    return reader.value(await reader.named(environment, source.path, source.secret));
  };
  const ask = row.ask as Ask | null;
  const hook = row.hook as Hook | null;
  const nothing: Ready = { http: null, socket: null, hide: [] };
  let problem: string | null = null;
  const found = await ready(kind, row.settings, look).catch((error): Ready => {
    if (!(error instanceof Refusal || error instanceof ProviderError)) throw error;
    problem = error.message;
    const { hosts, path } = placeOf(kind, row.settings);
    // The proxy still has to know that this place is taken, to say why it does not work.
    return hosts.length
      ? {
          ...nothing,
          http: {
            hosts,
            headers: [],
            aws: null,
            replace: [],
            methods: [],
            paths: path ? [path] : [],
            tools: [],
            ca: null,
          },
        }
      : nothing;
  });
  const key =
    hook && row.sealed
      ? (await ctx.services.keys.openFor(ctx.tx, ctx.org.id, row.sealed, { "agent-hook": row.id })).toString()
      : "";
  return {
    ...{ id: row.id, name: row.name, kind, problem, ...found },
    ask: ask && { methods: ask.methods, paths: ask.paths, tools: ask.tools },
    hook: hook && { ...hook, key },
  };
}

/**
 * Each session has credentials of its own from dynamic secrets. They are kept
 * sealed with it, so every proxy that serves it uses the same ones, and they
 * end with it. The row is locked, so two proxies do not make two.
 */
async function heldFor(ctx: Context, session: SessionRow) {
  const { tx, services, org } = ctx;
  const [row] = await tx
    .select({ held: agentSessions.held })
    .from(agentSessions)
    .where(eq(agentSessions.id, session.id))
    .for("update");
  const { keys } = services;
  const now: Held = row?.held
    ? JSON.parse((await keys.openFor(tx, org.id, row.held, place(session.id))).toString())
    : {};
  let changed = false;
  const good = async (name: string) => {
    const one = now[name];
    if (!one || Date.now() > one.until - (one.until - one.from) / 3) return;
    const [lease] = await tx.select({ state: leases.state }).from(leases).where(eq(leases.id, one.lease));
    return lease?.state === "active" ? one : undefined;
  };
  return {
    async part(name: string, part: string, reads: string[]) {
      let one = await good(name);
      if (!one) {
        const { row: from, environment } = await dynamicNamed(ctx, name);
        if (!reads.includes(`${environment}${from.path}`))
          throw new Refusal("not_allowed", `${name} is somewhere else now. Somebody has to save the service again.`);
        await patient(tx);
        const left = Math.ceil((session.expiresAt.getTime() - Date.now()) / 1000);
        const hidden = await hiddenOf(services, tx, from);
        const made = await issueLease(
          ctx,
          { ...from, environment, hidden },
          Math.min(from.longest, Math.max(60, left)),
        );
        one = {
          ...{ lease: made.row.id, from: Date.now(), until: made.row.expiresAt.getTime() },
          fields: Object.fromEntries(Object.entries(made.fields).map(([key, value]) => [key, String(value)])),
        };
        now[name] = one;
        changed = true;
      }
      const value = one.fields[part];
      if (value === undefined)
        throw new Refusal("not_found", `${name} has no ${part}. It has ${Object.keys(one.fields).join(", ")}.`);
      return value;
    },
    async keep() {
      if (!changed) return;
      const held = await keys.sealFor(tx, org.id, JSON.stringify(now), place(session.id));
      await tx.update(agentSessions).set({ held }).where(eq(agentSessions.id, session.id));
    },
  };
}
