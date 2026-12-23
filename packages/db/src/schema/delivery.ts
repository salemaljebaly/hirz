import { sql } from "drizzle-orm";
import {
  boolean,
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
import { organizations } from "./organizations";
import { environments, projects } from "./projects";

const org = () =>
  uuid()
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" });

/** A program inside a network of a customer that opens connections there for us. */
export const gateways = pgTable(
  "gateways",
  {
    id: id(),
    orgId: org(),
    name: text().notNull(),
    hash: text().notNull().unique(),
    hint: text().notNull(),
    /** What the server proves itself with to this gateway, and to no other. */
    publicKey: bytes().notNull(),
    sealed: bytes().notNull(),
    /** Since when none of its instances answers. Null also before the first one came. */
    offlineSince: time(),
    reportedAt: time(),
    seenAt: time(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.orgId, t.id), unique().on(t.orgId, t.name)],
);
/** Several instances of one gateway stand in for each other. */
export const gatewayInstances = pgTable(
  "gateway_instances",
  {
    id: id(),
    orgId: uuid().notNull(),
    gatewayId: uuid().notNull(),
    name: text().notNull(),
    version: text().notNull(),
    /** What it proves at the start of every connection that it is itself. */
    publicKey: bytes().notNull(),
    /** Which relay holds its call. Empty until one does. */
    relay: text().notNull(),
    address: text(),
    connectedAt: createdAt(),
    seenAt: time().notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.gatewayId], foreignColumns: [gateways.orgId, gateways.id] }).onDelete("cascade"),
    unique().on(t.gatewayId, t.publicKey),
  ],
);

/** One credential for one other service. What is secret in it is sealed. */
export const connections = pgTable(
  "connections",
  {
    id: id(),
    orgId: org(),
    kind: text().notNull(),
    name: text().notNull(),
    settings: jsonb().$type<Record<string, unknown>>().notNull(),
    sealed: bytes(),
    /** Null means every project may use it. */
    projects: uuid().array(),
    /** The way into a network that is closed from outside. */
    gatewayId: uuid(),
    account: text(),
    checkedAt: time(),
    failingSince: time(),
    lastError: text(),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.orgId, t.id),
    unique().on(t.orgId, t.name),
    foreignKey({ columns: [t.orgId, t.gatewayId], foreignColumns: [gateways.orgId, gateways.id] }),
  ],
);

export type SyncOptions = {
  prefix: string;
  suffix: string;
  deletes: "ours" | "all" | "never";
  repair: boolean;
  auto: boolean;
};
export type SyncState =
  | "new"
  | "waiting"
  | "running"
  | "in-step"
  | "changed-there"
  | "asks"
  | "limited"
  | "refused"
  | "unknown"
  | "down"
  | "blocked";

export const syncs = pgTable(
  "syncs",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    environmentId: uuid().notNull(),
    path: text().notNull(),
    connectionId: uuid().notNull(),
    kind: text().notNull(),
    name: text().notNull(),
    target: jsonb().$type<Record<string, unknown>>().notNull(),
    /** The same text for two syncs that write to the same place. */
    place: text().notNull(),
    options: jsonb().$type<SyncOptions>().notNull(),
    state: text().$type<SyncState>().notNull().default("new"),
    problem: text(),
    keys: text().array().notNull().default(sql`'{}'::text[]`),
    /** The plan that a person accepted and that was not carried out yet. */
    plan: text(),
    /** Folders whose values the person who accepted the plan could read. Values from elsewhere are not sent. */
    reads: text().array().notNull().default(sql`'{}'::text[]`),
    removing: boolean().notNull().default(false),
    pausedAt: time(),
    /** Something it reads changed at this moment. */
    dirtyAt: time(),
    /** Every value is written again in the next run. */
    everything: boolean().notNull().default(false),
    busyUntil: time(),
    failures: integer().notNull().default(0),
    /** Since when people know that it fails. They hear about it once, and once more when it is over. */
    reportedAt: time(),
    nextTryAt: time(),
    checkedAt: time(),
    syncedAt: time(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.orgId, t.projectId],
      foreignColumns: [projects.orgId, projects.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.orgId, t.projectId, t.environmentId],
      foreignColumns: [environments.orgId, environments.projectId, environments.id],
    }).onDelete("cascade"),
    foreignKey({ columns: [t.orgId, t.connectionId], foreignColumns: [connections.orgId, connections.id] }),
    unique().on(t.projectId, t.name),
    index().on(t.orgId, t.place),
    index().on(t.connectionId),
  ],
);

/** What a sync wrote, so it knows its own from what others put there. */
export const syncItems = pgTable(
  "sync_items",
  {
    orgId: org(),
    syncId: uuid()
      .notNull()
      .references(() => syncs.id, { onDelete: "cascade" }),
    key: text().notNull(),
    print: bytes().notNull(),
    /** How the other service marks this version: a revision, or the time of the last change. */
    mark: text(),
    writtenAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.syncId, t.key] })],
);

export const syncRuns = pgTable(
  "sync_runs",
  {
    id: id(),
    orgId: org(),
    syncId: uuid()
      .notNull()
      .references(() => syncs.id, { onDelete: "cascade" }),
    at: createdAt(),
    seconds: integer().notNull(),
    state: text().$type<SyncState>().notNull(),
    problem: text(),
    created: text().array().notNull(),
    updated: text().array().notNull(),
    deleted: text().array().notNull(),
    repaired: text().array().notNull(),
  },
  (t) => [index().on(t.syncId, t.id)],
);
