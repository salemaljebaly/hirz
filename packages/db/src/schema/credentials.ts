import { sql } from "drizzle-orm";
import {
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { bytes, createdAt, id, time } from "./columns";
import { connections } from "./delivery";
import { environments, projects, requests } from "./projects";

/** Where in a project something lives. Everything here goes when the project or the environment goes. */
const place = () => ({
  orgId: uuid().notNull(),
  projectId: uuid().notNull(),
  environmentId: uuid().notNull(),
  path: text().notNull(),
});
type Place = Record<"orgId" | "projectId" | "environmentId", never>;
const within = (t: Place) => [
  foreignKey({ columns: [t.orgId, t.projectId], foreignColumns: [projects.orgId, projects.id] }).onDelete("cascade"),
  foreignKey({
    columns: [t.orgId, t.projectId, t.environmentId],
    foreignColumns: [environments.orgId, environments.projectId, environments.id],
  }).onDelete("cascade"),
];

/** Something that credentials are made at when somebody asks for one. */
export const dynamicSecrets = pgTable(
  "dynamic_secrets",
  {
    id: id(),
    ...place(),
    connectionId: uuid(),
    kind: text().notNull(),
    name: text().notNull(),
    settings: jsonb().$type<Record<string, unknown>>().notNull(),
    sealed: bytes(),
    publicKey: text(),
    usual: integer().notNull(),
    longest: integer().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    ...within(t as never),
    foreignKey({ columns: [t.orgId, t.connectionId], foreignColumns: [connections.orgId, connections.id] }),
    unique().on(t.projectId, t.name),
    index().on(t.connectionId),
  ],
);

export type LeaseState = "issuing" | "active" | "ending" | "ended" | "failed";
/**
 * One credential that was made for somebody. The row is there before the other
 * service is asked, so whatever happens then, what was made can be found by
 * its name and taken away. The row has all that this needs, because the
 * dynamic secret may have changed since, or be gone.
 */
export const leases = pgTable(
  "leases",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    dynamicId: uuid().references(() => dynamicSecrets.id, { onDelete: "set null" }),
    /** As they were then, for whoever looks at it later. */
    dynamicName: text().notNull(),
    environment: text().notNull(),
    path: text().notNull(),
    connectionId: uuid(),
    kind: text().notNull(),
    settings: jsonb().$type<Record<string, unknown>>().notNull(),
    name: text().notNull(),
    holderKind: text().$type<"user" | "machine" | "agent">().notNull(),
    holderName: text().notNull(),
    /** Whose rights it was made with. When they are gone, the lease ends. */
    principalKind: text().$type<"user" | "machine">().notNull(),
    principalId: text().notNull(),
    tokenId: uuid(),
    state: text().$type<LeaseState>().notNull().default("issuing"),
    /** What the other side calls it, sealed. */
    sealed: bytes(),
    problem: text(),
    failures: integer().notNull().default(0),
    busyUntil: time(),
    nextTryAt: time(),
    reportedAt: time(),
    expiresAt: time().notNull(),
    latest: time().notNull(),
    endedAt: time(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.projectId], foreignColumns: [projects.orgId, projects.id] }).onDelete("cascade"),
    foreignKey({ columns: [t.orgId, t.connectionId], foreignColumns: [connections.orgId, connections.id] }),
    index().on(t.projectId, t.id),
    index().on(t.dynamicId),
    index().on(t.expiresAt).where(sql`state in ('issuing', 'active', 'ending')`),
  ],
);

export type RotationState = "new" | "ready" | "rotating" | "overlap" | "failing";
/** A credential that is changed on a schedule and written into secrets. */
export const rotations = pgTable(
  "rotations",
  {
    id: id(),
    ...place(),
    connectionId: uuid().notNull(),
    kind: text().notNull(),
    name: text().notNull(),
    settings: jsonb().$type<Record<string, unknown>>().notNull(),
    /** Which secret gets which part. */
    names: jsonb().$type<Record<string, string>>().notNull(),
    days: integer().notNull(),
    at: text().notNull(),
    overlap: integer().notNull(),
    state: text().$type<RotationState>().notNull().default("new"),
    /** Where a rotation that has begun is. It goes on from here, whatever happened. */
    step: text().$type<"making" | "checking" | "publishing">(),
    /** The credential in use, the one before it, and the one being made. */
    sealed: bytes(),
    problem: text(),
    /** Asked for by a person, and by whom. */
    askedBy: text(),
    /** It writes to a protected path, so nothing happens until this request is approved. */
    requestId: uuid().references(() => requests.id, { onDelete: "set null" }),
    /** The old one ends as soon as the new one is there. */
    cut: boolean().notNull().default(false),
    pausedAt: time(),
    removing: boolean().notNull().default(false),
    count: integer().notNull().default(0),
    failures: integer().notNull().default(0),
    busyUntil: time(),
    nextTryAt: time(),
    reportedAt: time(),
    rotatedAt: time(),
    oldEndsAt: time(),
    nextAt: time(),
    createdAt: createdAt(),
  },
  (t) => [
    ...within(t as never),
    foreignKey({ columns: [t.orgId, t.connectionId], foreignColumns: [connections.orgId, connections.id] }),
    uniqueIndex().on(t.projectId, t.name).where(sql`not removing`),
    index().on(t.connectionId),
    index().on(t.requestId).where(sql`request_id is not null`),
  ],
);
export const rotationRuns = pgTable(
  "rotation_runs",
  {
    id: id(),
    orgId: uuid().notNull(),
    rotationId: uuid()
      .notNull()
      .references(() => rotations.id, { onDelete: "cascade" }),
    at: createdAt(),
    by: text().notNull(),
    result: text().$type<"rotated" | "failed" | "retired">().notNull(),
    step: text().$type<"making" | "checking" | "publishing" | "retiring">(),
    problem: text(),
  },
  (t) => [index().on(t.rotationId, t.id)],
);

/**
 * A credential that nothing uses. Whoever tries it found it where it does not
 * belong.
 */
export const decoys = pgTable(
  "decoys",
  {
    id: id(),
    ...place(),
    connectionId: uuid().notNull(),
    kind: text().notNull(),
    name: text().notNull(),
    settings: jsonb().$type<Record<string, unknown>>().notNull(),
    names: jsonb().$type<Record<string, string>>().notNull(),
    /** What the other side calls it. */
    handle: jsonb().$type<Record<string, unknown>>().notNull(),
    /** The part of an address of ours that belongs to this one alone. */
    hash: text().notNull().unique(),
    /** Uses up to here are known. */
    seenAt: time(),
    checkedAt: time(),
    problem: text(),
    createdAt: createdAt(),
  },
  (t) => [
    ...within(t as never),
    foreignKey({ columns: [t.orgId, t.connectionId], foreignColumns: [connections.orgId, connections.id] }),
    unique().on(t.projectId, t.name),
    index().on(t.connectionId),
  ],
);
export const decoyUses = pgTable(
  "decoy_uses",
  {
    id: id(),
    orgId: uuid().notNull(),
    decoyId: uuid()
      .notNull()
      .references(() => decoys.id, { onDelete: "cascade" }),
    /** What the other side calls this use, so it is told once. */
    use: text().notNull(),
    at: time().notNull(),
    address: text(),
    client: text(),
    what: text(),
  },
  (t) => [unique().on(t.decoyId, t.use)],
);
