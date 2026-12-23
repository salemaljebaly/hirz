import { sql } from "drizzle-orm";
import {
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
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { bytes, createdAt, id, time } from "./columns";
import { connections, gateways } from "./delivery";
import { environments, projects } from "./projects";

const inProject = (t: { orgId: never; projectId: never }) =>
  foreignKey({ columns: [t.orgId, t.projectId], foreignColumns: [projects.orgId, projects.id] }).onDelete("cascade");

/** What a session may do. A session keeps a copy, so a change here counts for the next one. */
export const accountTemplates = pgTable(
  "account_templates",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    name: text().notNull(),
    rules: jsonb().$type<Record<string, unknown>>().notNull(),
    /** The one that accounts get when nobody chose. */
    usual: boolean().notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    inProject(t as never),
    unique().on(t.projectId, t.name),
    unique().on(t.orgId, t.projectId, t.id),
    uniqueIndex().on(t.projectId).where(sql`usual`),
  ],
);

/** Somewhere to sign in. The credential is a place in the project, and never a value. */
export const logins = pgTable(
  "logins",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    environmentId: uuid().notNull(),
    path: text().notNull(),
    name: text().notNull(),
    description: text().notNull(),
    kind: text().notNull(),
    settings: jsonb().$type<Record<string, unknown>>().notNull(),
    /** Folders whose values whoever set it up could read. Values from elsewhere are not used. */
    reads: text().array().notNull(),
    gatewayId: uuid(),
    templateId: uuid().notNull(),
    /** Whether the credential opened it when it was last tried. */
    works: boolean(),
    problem: text(),
    checkedAt: time(),
    nextCheckAt: time().default(sql`now()`),
    usedAt: time(),
    createdAt: createdAt(),
  },
  (t) => [
    inProject(t as never),
    foreignKey({
      columns: [t.orgId, t.projectId, t.environmentId],
      foreignColumns: [environments.orgId, environments.projectId, environments.id],
    }).onDelete("cascade"),
    foreignKey({ columns: [t.orgId, t.gatewayId], foreignColumns: [gateways.orgId, gateways.id] }),
    foreignKey({
      columns: [t.orgId, t.projectId, t.templateId],
      foreignColumns: [accountTemplates.orgId, accountTemplates.projectId, accountTemplates.id],
    }),
    unique().on(t.projectId, t.name),
    unique().on(t.orgId, t.projectId, t.id),
    index().on(t.gatewayId),
    index().on(t.templateId),
    index().on(t.environmentId),
    index().on(t.nextCheckAt),
  ],
);

/** One person at one account. What it says about them stays true when the account is gone. */
export const accountSessions = pgTable(
  "account_sessions",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    accountId: uuid(),
    accountName: text().notNull(),
    kind: text().notNull(),
    environment: text().notNull(),
    path: text().notNull(),
    /** Whose rights it has, and who acts: the same, or an agent of theirs. */
    principalKind: text().notNull(),
    principalId: text().notNull(),
    holderKind: text().notNull(),
    holderId: text().notNull(),
    holderName: text().notNull(),
    /** The token that it was started with. When that is cut off, so is this. */
    tokenId: text(),
    reason: text(),
    tokenHash: text().notNull().unique(),
    rules: jsonb().$type<Record<string, unknown>>().notNull(),
    /** Credentials that were made for it, sealed. */
    held: bytes(),
    shown: boolean().notNull().default(false),
    state: text().$type<"active" | "ended">().notNull().default("active"),
    streams: integer().notNull().default(0),
    parts: integer().notNull().default(0),
    bytes: bigint({ mode: "number" }).notNull().default(0),
    commands: integer().notNull().default(0),
    refused: integer().notNull().default(0),
    /** Somebody did something then. */
    usedAt: createdAt(),
    startedAt: createdAt(),
    endsAt: time().notNull(),
    endedAt: time(),
    endedWhy: text(),
    endedBy: text(),
    /** Rotations that have to run now that it is over, until each of them has. */
    owes: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    credential: text().$type<"none" | "changing" | "changed" | "failed">().notNull().default("none"),
    keepUntil: time(),
    recorded: boolean().notNull().default(true),
  },
  (t) => [
    inProject(t as never),
    foreignKey({ columns: [t.accountId], foreignColumns: [logins.id] }).onDelete("set null"),
    index().on(t.orgId, t.id),
    index().on(t.projectId, t.id),
    index().on(t.accountId),
    index().on(t.endsAt).where(sql`state = 'active'`),
    index().on(t.endedAt).where(sql`credential = 'changing'`),
    index().on(t.keepUntil).where(sql`recorded`),
    check("account_sessions_state", sql`${t.state} in ('active', 'ended')`),
    check(
      "account_sessions_ended",
      sql`(${t.state} = 'ended') = (${t.endedAt} is not null) and (${t.state} = 'ended') = (${t.endedWhy} is not null)`,
    ),
    check("account_sessions_credential", sql`${t.credential} in ('none', 'changing', 'changed', 'failed')`),
  ],
);
/** A second or so of a recording, packed and sealed. Its number is sealed with it, so none can be moved or left out. */
export const accountSessionParts = pgTable(
  "account_session_parts",
  {
    orgId: uuid().notNull(),
    sessionId: uuid()
      .notNull()
      .references(() => accountSessions.id, { onDelete: "cascade" }),
    number: integer().notNull(),
    sealed: bytes().notNull(),
  },
  (t) => [primaryKey({ columns: [t.sessionId, t.number] })],
);

/** Where accounts are searched that nobody has told us about. */
export const accountSearches = pgTable(
  "account_searches",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    connectionId: uuid().notNull(),
    name: text().notNull(),
    days: integer().notNull(),
    nextLookAt: time().default(sql`now()`),
    busyUntil: time(),
    lastLookAt: time(),
    problem: text(),
    createdAt: createdAt(),
  },
  (t) => [
    inProject(t as never),
    foreignKey({ columns: [t.orgId, t.connectionId], foreignColumns: [connections.orgId, connections.id] }),
    unique().on(t.projectId, t.name),
    unique().on(t.orgId, t.id),
    index().on(t.connectionId),
    index().on(t.nextLookAt),
  ],
);
export const foundAccounts = pgTable(
  "found_accounts",
  {
    id: id(),
    orgId: uuid().notNull(),
    searchId: uuid().notNull(),
    /** What the other side calls it for ever. */
    externalId: text().notNull(),
    name: text().notNull(),
    about: text().notNull(),
    strong: boolean().notNull(),
    enabled: boolean().notNull(),
    service: boolean().notNull(),
    changedAt: time(),
    usedAt: time(),
    firstSeenAt: createdAt(),
    goneAt: time(),
  },
  (t) => [
    foreignKey({
      columns: [t.orgId, t.searchId],
      foreignColumns: [accountSearches.orgId, accountSearches.id],
    }).onDelete("cascade"),
    unique().on(t.searchId, t.externalId),
    index().on(t.searchId, t.id),
  ],
);
