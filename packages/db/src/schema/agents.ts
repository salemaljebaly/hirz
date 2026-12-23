import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  type PgColumn,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { tokens } from "./access";
import { bytes, createdAt, id, time } from "./columns";
import { organizations } from "./organizations";
import { projects } from "./projects";

const place = () => ({ orgId: uuid().notNull(), projectId: uuid().notNull() });
const inProject = (t: { orgId: PgColumn; projectId: PgColumn }) =>
  foreignKey({ columns: [t.orgId, t.projectId], foreignColumns: [projects.orgId, projects.id] }).onDelete("cascade");
const updatedAt = () => time().notNull().defaultNow();

/** Something that agents can reach. Its credential is a place in the project, and never a value. */
export const agentServices = pgTable(
  "agent_services",
  {
    id: id(),
    ...place(),
    name: text().notNull(),
    kind: text().notNull(),
    settings: jsonb().$type<Record<string, unknown>>().notNull(),
    variables: jsonb().$type<Record<string, string>>().notNull(),
    /** What a person has to approve, and who. */
    ask: jsonb().$type<Record<string, unknown>>(),
    hook: jsonb().$type<Record<string, unknown>>(),
    /** The key that a hook checks our question with. */
    sealed: bytes(),
    /** Folders whose values whoever set it up could read. Values from elsewhere are not used. */
    reads: text().array().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [inProject(t), unique().on(t.projectId, t.name), unique().on(t.orgId, t.id)],
);

export const agentSkills = pgTable(
  "agent_skills",
  {
    id: id(),
    ...place(),
    name: text().notNull(),
    description: text().notNull(),
    text: text().notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [inProject(t), unique().on(t.projectId, t.name), unique().on(t.orgId, t.id)],
);

/** What one kind of agent gets. */
export const agentBundles = pgTable(
  "agent_bundles",
  {
    id: id(),
    ...place(),
    name: text().notNull(),
    description: text().notNull(),
    elsewhere: text().$type<"refuse" | "open">().notNull(),
    hosts: text().array().notNull(),
    variables: jsonb().$type<Record<string, string>>().notNull(),
    longest: integer().notNull(),
    /** Goes up with every change to it or to what is in it, so a proxy sees that it has to ask again. */
    revision: integer().notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    inProject(t),
    unique().on(t.projectId, t.name),
    unique().on(t.orgId, t.id),
    check("agent_bundles_elsewhere", sql`${t.elsewhere} in ('refuse','open')`),
  ],
);
const ofBundle = (t: { orgId: PgColumn; bundleId: PgColumn }) =>
  foreignKey({ columns: [t.orgId, t.bundleId], foreignColumns: [agentBundles.orgId, agentBundles.id] }).onDelete(
    "cascade",
  );
export const agentBundleServices = pgTable(
  "agent_bundle_services",
  { orgId: uuid().notNull(), bundleId: uuid().notNull(), serviceId: uuid().notNull() },
  (t) => [
    primaryKey({ columns: [t.bundleId, t.serviceId] }),
    index().on(t.serviceId),
    ofBundle(t),
    foreignKey({ columns: [t.orgId, t.serviceId], foreignColumns: [agentServices.orgId, agentServices.id] }).onDelete(
      "cascade",
    ),
  ],
);
export const agentBundleSkills = pgTable(
  "agent_bundle_skills",
  { orgId: uuid().notNull(), bundleId: uuid().notNull(), skillId: uuid().notNull() },
  (t) => [
    primaryKey({ columns: [t.bundleId, t.skillId] }),
    index().on(t.skillId),
    ofBundle(t),
    foreignKey({ columns: [t.orgId, t.skillId], foreignColumns: [agentSkills.orgId, agentSkills.id] }).onDelete(
      "cascade",
    ),
  ],
);
export const agentBundleMembers = pgTable(
  "agent_bundle_members",
  {
    orgId: uuid().notNull(),
    bundleId: uuid().notNull(),
    kind: text().$type<"user" | "group" | "machine">().notNull(),
    principalId: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.bundleId, t.kind, t.principalId] }), index().on(t.principalId), ofBundle(t)],
);

/**
 * One agent at work. Its token says whose rights it has, until when, and
 * what it was started by, so it ends as every other token does.
 */
export const agentSessions = pgTable(
  "agent_sessions",
  {
    /** The same as that of its token. */
    id: uuid()
      .primaryKey()
      .references(() => tokens.id, { onDelete: "cascade" }),
    ...place(),
    bundleId: uuid(),
    bundleName: text().notNull(),
    task: text().notNull(),
    /** Null is everything in the bundle. */
    services: uuid().array(),
    /** What a proxy that serves only this session proves itself with. */
    keyHash: text().notNull().unique(),
    /** Credentials that were made for it, sealed. */
    held: bytes(),
    requests: integer().notNull().default(0),
    refused: integer().notNull().default(0),
    seenAt: time(),
    endedAt: time(),
    endedBy: text(),
    createdAt: createdAt(),
  },
  (t) => [
    inProject(t),
    foreignKey({ columns: [t.bundleId], foreignColumns: [agentBundles.id] }).onDelete("set null"),
    index().on(t.orgId, t.id),
    index().on(t.projectId, t.id),
    index().on(t.bundleId),
  ],
);
/** What an agent asked for. Queries and bodies are never kept. */
export const agentRequests = pgTable(
  "agent_requests",
  {
    id: id(),
    orgId: uuid().notNull(),
    sessionId: uuid()
      .notNull()
      .references(() => agentSessions.id, { onDelete: "cascade" }),
    at: time().notNull(),
    service: text(),
    method: text().notNull(),
    target: text().notNull(),
    tool: text(),
    status: integer(),
    outcome: text().$type<"allowed" | "refused" | "waiting" | "failed">().notNull(),
    reason: text(),
    ms: integer().notNull(),
  },
  (t) => [index().on(t.sessionId, t.id), index().on(t.at)],
);
/** One request that a person decides on. What is approved is this request, and no other. */
export const agentAsks = pgTable(
  "agent_asks",
  {
    id: id(),
    ...place(),
    sessionId: uuid()
      .notNull()
      .references(() => agentSessions.id, { onDelete: "cascade" }),
    serviceId: uuid(),
    service: text().notNull(),
    kind: text().notNull(),
    title: text().notNull(),
    /** Of everything that would be sent. */
    digest: text().notNull(),
    sealed: bytes().notNull(),
    /** As they were when it was asked. */
    approvers: jsonb().$type<{ kind: "user" | "group"; id: string }[]>().notNull(),
    state: text().$type<"open" | "approved" | "refused" | "used" | "expired">().notNull().default("open"),
    decidedBy: text(),
    decidedAt: time(),
    note: text(),
    expiresAt: time().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    inProject(t),
    index().on(t.sessionId, t.digest),
    index().on(t.projectId, t.state),
    check("agent_asks_state", sql`${t.state} in ('open','approved','refused','used','expired')`),
  ],
);

export const agentProxies = pgTable(
  "agent_proxies",
  {
    id: id(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text().notNull(),
    hash: text().notNull().unique(),
    hint: text().notNull(),
    address: text(),
    version: text(),
    fingerprint: text(),
    seenAt: time(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.orgId, t.name)],
);
