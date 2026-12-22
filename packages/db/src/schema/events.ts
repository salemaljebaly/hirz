import {
  bigint,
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
import { projects } from "./projects";

const org = () =>
  uuid()
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" });
const project = {
  orgId: uuid().notNull(),
  projectId: uuid().notNull(),
};
const inProject = (t: { orgId: any; projectId: any }) =>
  foreignKey({ columns: [t.orgId, t.projectId], foreignColumns: [projects.orgId, projects.id] }).onDelete("cascade");
const number = () => bigint({ mode: "number" });

/** The number of the last event. Its row is held until the end of a transaction, so numbers appear in their order. */
export const eventCounters = pgTable("event_counters", { ...project, last: number().notNull() }, (t) => [
  primaryKey({ columns: [t.projectId] }),
  inProject(t),
]);

/** What happened in a project, written together with what happened. Names, and never a value. */
export const projectEvents = pgTable(
  "project_events",
  {
    ...project,
    number: number().notNull(),
    at: createdAt(),
    kind: text().notNull(),
    by: jsonb().$type<{ kind: string; id: string; name: string }>().notNull(),
    data: jsonb().$type<Record<string, unknown>>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.number] }), inProject(t), index().on(t.at)],
);

export const webhooks = pgTable(
  "webhooks",
  {
    id: id(),
    ...project,
    name: text().notNull(),
    kind: text().notNull(),
    language: text().notNull().default("en"),
    settings: jsonb().$type<Record<string, unknown>>().notNull(),
    /** The secret settings and the signing keys. */
    sealed: bytes(),
    /** Empty means every kind of event. */
    events: text().array().notNull(),
    environments: text().array().notNull(),
    path: text().notNull(),
    /** The last event that the other side confirmed, or that it does not want. */
    position: number().notNull(),
    pausedAt: time(),
    sentAt: time(),
    failingSince: time(),
    failures: integer().notNull().default(0),
    nextTryAt: time(),
    busyUntil: time(),
    lastError: text(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.projectId, t.name), inProject(t)],
);

/** Every try, so whoever looks for a missing message sees what the other side said. */
export const webhookTries = pgTable(
  "webhook_tries",
  {
    id: id(),
    orgId: org(),
    webhookId: uuid()
      .notNull()
      .references(() => webhooks.id, { onDelete: "cascade" }),
    event: number().notNull(),
    kind: text().notNull(),
    at: createdAt(),
    milliseconds: integer().notNull(),
    /** Empty means it was taken. */
    error: text(),
  },
  (t) => [index().on(t.webhookId, t.id)],
);

/** What one person is told, in the product and by mail. */
export const notices = pgTable(
  "notices",
  {
    id: id(),
    orgId: org(),
    projectId: uuid().references(() => projects.id, { onDelete: "cascade" }),
    userId: text().notNull(),
    kind: text().notNull(),
    /** What it is about. Nobody is told twice about the same thing. */
    about: text().notNull(),
    data: jsonb().$type<Record<string, string>>().notNull(),
    page: text().notNull(),
    readAt: time(),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.orgId, t.userId, t.kind, t.about),
    index().on(t.orgId, t.userId, t.id),
    index().on(t.createdAt),
  ],
);
/** Kinds that a person does not want by mail. In the product they still see them. */
export const noticeSettings = pgTable(
  "notice_settings",
  { orgId: org(), userId: text().notNull(), withoutMail: text().array().notNull() },
  (t) => [primaryKey({ columns: [t.orgId, t.userId] })],
);
