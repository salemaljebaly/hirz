import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { bytes, createdAt, id, time } from "./columns";
import { type Attributes, organizations, type Rule } from "./organizations";

const org = () =>
  uuid()
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" });

export const machines = pgTable(
  "machines",
  {
    id: id(),
    orgId: org(),
    name: text().notNull(),
    role: text().notNull(),
    attributes: jsonb().$type<Attributes>().notNull().default({}),
    disabledAt: time(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.orgId, t.name), unique().on(t.orgId, t.id)],
);

export type MachineMethod =
  | "universal"
  | "token"
  | "aws"
  | "gcp"
  | "azure"
  | "kubernetes"
  | "oidc"
  | "jwt"
  | "ldap"
  | "tls"
  | "spiffe"
  | "alicloud"
  | "oci";

export const machineTemplates = pgTable(
  "machine_templates",
  {
    id: id(),
    orgId: org(),
    name: text().notNull(),
    kind: text().$type<MachineMethod>().notNull(),
    settings: jsonb().$type<Record<string, unknown>>().notNull(),
    sealed: bytes(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.orgId, t.name)],
);

/** One way for a machine to prove who it is. */
export const machineMethods = pgTable(
  "machine_methods",
  {
    id: id(),
    orgId: uuid().notNull(),
    machineId: uuid().notNull(),
    kind: text().$type<MachineMethod>().notNull(),
    templateId: uuid().references(() => machineTemplates.id, { onDelete: "restrict" }),
    settings: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    sealed: bytes(),
    networks: text().array().notNull().default(sql`'{}'::text[]`),
    tokenSeconds: integer().notNull().default(3600),
    tokenMaxUses: integer(),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.machineId, t.kind),
    foreignKey({
      columns: [t.orgId, t.machineId],
      foreignColumns: [machines.orgId, machines.id],
    }).onDelete("cascade"),
    check("machine_methods_seconds", sql`${t.tokenSeconds} between 60 and 31536000`),
  ],
);

export const clientSecrets = pgTable(
  "client_secrets",
  {
    id: id(),
    orgId: org(),
    methodId: uuid()
      .notNull()
      .references(() => machineMethods.id, { onDelete: "cascade" }),
    label: text().notNull().default(""),
    hash: text().notNull().unique(),
    hint: text().notNull(),
    maxUses: integer(),
    uses: integer().notNull().default(0),
    expiresAt: time(),
    revokedAt: time(),
    createdAt: createdAt(),
  },
  (t) => [check("client_secrets_uses", sql`${t.maxUses} is null or ${t.uses} <= ${t.maxUses}`)],
);

/** Proofs that may be used once, kept until they expire on their own. */
export const usedProofs = pgTable(
  "used_proofs",
  { orgId: org(), hash: text().notNull(), address: text().notNull(), expiresAt: time().notNull() },
  (t) => [primaryKey({ columns: [t.orgId, t.hash] }), index().on(t.expiresAt)],
);

export type TokenKind = "personal" | "machine" | "agent" | "oauth" | "refresh" | "session";

/** Every bearer token of the product. Only its hash is stored. */
export const tokens = pgTable(
  "tokens",
  {
    id: id(),
    orgId: org(),
    kind: text().$type<TokenKind>().notNull(),
    principalKind: text().$type<"user" | "machine">().notNull(),
    principalId: text().notNull(),
    parentId: uuid(),
    /** The way a machine signed in to get it. Without that way the token is gone too. */
    methodId: uuid().references(() => machineMethods.id, { onDelete: "cascade" }),
    appId: uuid().references((): AnyPgColumn => oauthApps.id, { onDelete: "cascade" }),
    name: text().notNull(),
    hash: text().notNull().unique(),
    hint: text().notNull(),
    /** Narrows what the principal may do. It never adds anything. */
    limits: jsonb().$type<Rule[]>(),
    networks: text().array().notNull().default(sql`'{}'::text[]`),
    maxUses: integer(),
    uses: integer().notNull().default(0),
    expiresAt: time(),
    revokedAt: time(),
    lastUsedAt: time(),
    createdAt: createdAt(),
  },
  (t) => [
    index().on(t.orgId, t.principalId),
    index().on(t.parentId),
    check("tokens_uses", sql`${t.maxUses} is null or ${t.uses} <= ${t.maxUses}`),
    check("tokens_kind", sql`${t.kind} in ('personal','machine','agent','oauth','refresh','session')`),
  ],
);

/** What a search looks through. The index is on these exact words. */
export const auditWords = sql.raw(
  `(action || ' ' || actor_name || ' ' || coalesce(target, '') || ' ' || coalesce(ip, '') || ' ' || request_id)`,
);
export const auditEvents = pgTable(
  "audit_events",
  {
    id: id(),
    orgId: org(),
    projectId: uuid(),
    at: createdAt(),
    actorKind: text().notNull(),
    actorId: text().notNull(),
    actorName: text().notNull(),
    /** The real person while somebody looks at the product as another member. */
    onBehalfOf: text(),
    action: text().notNull(),
    outcome: text().$type<"allowed" | "refused" | "failed" | "unknown">().notNull(),
    target: text(),
    ip: text(),
    client: text(),
    requestId: text().notNull(),
    details: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [
    index().on(t.orgId, t.id),
    index().on(t.orgId, t.projectId, t.id),
    index().on(t.orgId, t.actorId, t.id),
    index().on(t.orgId, t.action, t.id),
    // Trouble is rare, so finding it must not mean walking over everything else.
    index("audit_events_trouble").on(t.orgId, t.id).where(sql`outcome <> 'allowed'`),
    index("audit_events_words").using("gin", t.orgId, sql`${auditWords} gin_trgm_ops`),
    check("audit_events_outcome", sql`${t.outcome} in ('allowed','refused','failed','unknown')`),
  ],
);

export const auditStreams = pgTable("audit_streams", {
  id: id(),
  orgId: org(),
  name: text().notNull(),
  kind: text().notNull(),
  settings: jsonb().$type<Record<string, unknown>>().notNull(),
  sealed: bytes(),
  pausedAt: time(),
  sentAt: time(),
  failingSince: time(),
  failures: integer().notNull().default(0),
  nextTryAt: time(),
  /** One sender at a time, so the order stays. */
  busyUntil: time(),
  lastError: text(),
  createdAt: createdAt(),
});
/**
 * Events that a stream did not confirm yet. They are written together with the
 * event, so an event that exists is either here or was delivered.
 */
export const auditWaiting = pgTable(
  "audit_waiting",
  {
    orgId: org(),
    streamId: uuid()
      .notNull()
      .references(() => auditStreams.id, { onDelete: "cascade" }),
    eventId: uuid().notNull(),
  },
  (t) => [primaryKey({ columns: [t.streamId, t.eventId] }), index().on(t.eventId)],
);

export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    orgId: org(),
    actorId: text().notNull(),
    key: text().notNull(),
    requestHash: text().notNull(),
    status: integer(),
    response: bytes(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.actorId, t.key] }), index().on(t.createdAt)],
);

/** Counters for limits. Rows are short-lived and hold no personal data. */
export const rateLimits = pgTable(
  "rate_limits",
  {
    key: text().primaryKey(),
    count: bigint({ mode: "number" }).notNull(),
    resetsAt: time().notNull(),
  },
  (t) => [index().on(t.resetsAt)],
);

/** A command line that waits for a person to say yes. It belongs to nobody until then, so only the system role sees it. */
export const deviceLogins = pgTable("device_logins", {
  id: id(),
  code: text().notNull().unique(),
  name: text().notNull(),
  address: text().notNull(),
  proof: text().notNull(),
  userId: text(),
  organizationId: uuid().references(() => organizations.id, { onDelete: "cascade" }),
  tokenDays: integer(),
  expiresAt: time().notNull(),
  createdAt: createdAt(),
});

/** Between a person's yes and the agent's program collecting its token. Lives for minutes, used once. */
export const agentCodes = pgTable("agent_codes", {
  hash: text().primaryKey(),
  organizationId: uuid()
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  userId: text().notNull(),
  name: text().notNull(),
  clientId: text().notNull(),
  redirectUri: text().notNull(),
  challenge: text().notNull(),
  limits: jsonb().$type<Rule[]>().notNull(),
  days: integer().notNull(),
  expiresAt: time().notNull(),
});

/** A program of the customer that acts for people who allowed it. */
export const oauthApps = pgTable(
  "oauth_apps",
  {
    id: id(),
    orgId: org(),
    name: text().notNull(),
    hash: text().notNull(),
    hint: text().notNull(),
    redirectUris: text().array().notNull(),
    /** The most it may ask for: names of actions. */
    scopes: text().array().notNull(),
    /** It may trade a token of a person for a narrower one, to pass it on to another service. */
    mayExchange: boolean().notNull().default(false),
    tokenSeconds: integer().notNull().default(3600),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.orgId, t.name)],
);
