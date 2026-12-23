import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, jsonb, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { bytes, createdAt, id, time } from "./columns";
import { connections } from "./delivery";
import { projects } from "./projects";

/** Repositories at other services that are read for secrets, now and after every push. */
export const repositories = pgTable(
  "repositories",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    connectionId: uuid()
      .notNull()
      .references(() => connections.id),
    /** What the service calls it for ever. Its name can change. */
    externalId: text().notNull(),
    name: text().notNull(),
    url: text().notNull(),
    /** The commit of every branch and tag up to which it was read. */
    heads: jsonb().$type<Record<string, string>>().notNull().default({}),
    /** Findings that its own `.hirz-allow` lets stay. */
    allowed: text().array().notNull().default(sql`'{}'::text[]`),
    commits: integer().notNull().default(0),
    /** Its history was too long, so only the end of it was read. */
    partial: boolean().notNull().default(false),
    /** The webhook at the service, and the hash of the token in the address that it calls. */
    hookId: text(),
    hookHash: text().unique(),
    hookHeardAt: time(),
    /** The last push was announced. Until then it is asked often. */
    told: boolean().notNull().default(false),
    nextLookAt: time(),
    /** Somebody is reading it until then. After that they were killed, and somebody else may begin. */
    busyUntil: time(),
    lastLookAt: time(),
    failures: integer().notNull().default(0),
    problem: text(),
    reportedAt: time(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.projectId], foreignColumns: [projects.orgId, projects.id] }).onDelete("cascade"),
    unique().on(t.projectId, t.connectionId, t.externalId),
    unique().on(t.orgId, t.projectId, t.id),
    index().on(t.connectionId),
    index().on(t.nextLookAt),
  ],
);

/** A secret that was found in a repository. The secret itself is nowhere here. */
export const leaks = pgTable(
  "leaks",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    repositoryId: uuid().notNull(),
    rule: text().notNull(),
    title: text().notNull(),
    /** The name that stands beside it, such as DB_PASSWORD. */
    name: text(),
    path: text().notNull(),
    line: integer().notNull(),
    commit: text().notNull(),
    author: text().notNull(),
    committedAt: time().notNull(),
    /** Enough to recognise it, and too little to use it. */
    shown: text().notNull(),
    /** Made with the key of the project, as for the values that are kept here, so the two can be compared. */
    mark: bytes().notNull(),
    /** The same with a line end after it. Files are often kept like that. */
    markOfFile: bytes().notNull(),
    /** What `.hirz-allow` calls it. */
    fingerprint: text().notNull(),
    state: text().$type<"open" | "changed" | "fine">().notNull().default("open"),
    note: text(),
    closedBy: text(),
    closedAt: time(),
    foundAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.orgId, t.projectId, t.repositoryId],
      foreignColumns: [repositories.orgId, repositories.projectId, repositories.id],
    }).onDelete("cascade"),
    unique().on(t.repositoryId, t.path, t.mark),
    index().on(t.projectId, t.mark),
    index().on(t.projectId, t.state, t.id),
    check("leaks_state", sql`${t.state} in ('open', 'changed', 'fine')`),
    check("leaks_closed", sql`(${t.state} = 'open') = (${t.closedAt} is null)`),
  ],
);
