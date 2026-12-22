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
    account: text(),
    checkedAt: time(),
    failingSince: time(),
    lastError: text(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.orgId, t.id), unique().on(t.orgId, t.name)],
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
