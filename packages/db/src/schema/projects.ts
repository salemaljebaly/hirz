import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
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
import { organizations, type Rule } from "./organizations";

const org = () =>
  uuid()
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" });

export const projects = pgTable(
  "projects",
  {
    id: id(),
    orgId: org(),
    name: text().notNull(),
    slug: text().notNull(),
    description: text().notNull().default(""),
    deletionProtected: boolean().notNull().default(false),
    keepVersions: integer().notNull().default(0),
    /** How many days before a certificate ends people are told. */
    certificateAlerts: integer().array().notNull().default([30, 14, 7, 1]),
    templateId: uuid(),
    deletedAt: time(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.orgId, t.id), uniqueIndex("projects_slug").on(t.orgId, t.slug).where(sql`deleted_at is null`)],
);

/** A child of a project always belongs to the same organisation as the project. */
const inProject = (t: { orgId: any; projectId: any }) =>
  foreignKey({
    columns: [t.orgId, t.projectId],
    foreignColumns: [projects.orgId, projects.id],
  }).onDelete("cascade");

export const projectKeys = pgTable(
  "project_keys",
  {
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    version: integer().notNull(),
    orgKeyVersion: integer().notNull(),
    wrapped: bytes().notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.version] }), inProject(t)],
);

export const environments = pgTable(
  "environments",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    name: text().notNull(),
    slug: text().notNull(),
    position: integer().notNull(),
    /** Goes up with every change to a secret, a folder or an import in it. Triggers do that, so no code can forget it. */
    stamp: bigint({ mode: "number" }).notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.projectId, t.slug), unique().on(t.orgId, t.projectId, t.id), inProject(t)],
);

const inEnvironment = (t: { orgId: any; projectId: any; environmentId: any }) =>
  foreignKey({
    columns: [t.orgId, t.projectId, t.environmentId],
    foreignColumns: [environments.orgId, environments.projectId, environments.id],
  }).onDelete("cascade");

export const folders = pgTable(
  "folders",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    environmentId: uuid().notNull(),
    /** Always starts with `/`; the root folder is `/` itself. */
    path: text().notNull(),
    /** Kept, so the history of the secrets that were in it stays readable. */
    deletedAt: time(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("folders_live_path").on(t.environmentId, t.path).where(sql`deleted_at is null`),
    unique().on(t.orgId, t.environmentId, t.id),
    inEnvironment(t),
    check("folders_path", sql`${t.path} = '/' or ${t.path} ~ '^(/[A-Za-z0-9_-]+)+$'`),
  ],
);

/** What is told about a secret that is a file. What is in it is sealed like every value. */
export type SecretFile = { name: string; size: number };
export type Reminder = { everyDays: number; note?: string };

export const secrets = pgTable(
  "secrets",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    environmentId: uuid().notNull(),
    folderId: uuid().notNull(),
    name: text().notNull(),
    /** Set on a personal value: only this person reads it. */
    ownerId: text(),
    version: integer().notNull(),
    tags: text().array().notNull().default(sql`'{}'::text[]`),
    reminder: jsonb().$type<Reminder>(),
    remindOn: date({ mode: "string" }),
    /** Set while something else owns the value, for example a rotation. */
    managedBy: text(),
    /** Set on a secret that is a file. */
    file: jsonb().$type<SecretFile>(),
    lastReadAt: time(),
    deletedAt: time(),
    createdAt: createdAt(),
    updatedAt: createdAt(),
  },
  (t) => [
    uniqueIndex("secrets_shared_name").on(t.folderId, t.name).where(sql`owner_id is null and deleted_at is null`),
    uniqueIndex("secrets_personal_name")
      .on(t.folderId, t.name, t.ownerId)
      .where(sql`owner_id is not null and deleted_at is null`),
    unique().on(t.orgId, t.projectId, t.id),
    foreignKey({
      columns: [t.orgId, t.environmentId, t.folderId],
      foreignColumns: [folders.orgId, folders.environmentId, folders.id],
    }).onDelete("cascade"),
    inEnvironment(t),
    index().on(t.environmentId, t.name),
    index("secrets_reminders").on(t.remindOn).where(sql`remind_on is not null and deleted_at is null`),
    index("secrets_files").on(t.projectId).where(sql`file is not null and deleted_at is null`),
    check("secrets_file", sql`${t.file} is null or (${t.file} ? 'name' and (${t.file}->>'size')::int >= 0)`),
    check("secrets_name", sql`length(${t.name}) <= 512 and ${t.name} ~ '^[^[:space:]/=:]+$'`),
  ],
);

export const secretVersions = pgTable(
  "secret_versions",
  {
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    secretId: uuid().notNull(),
    version: integer().notNull(),
    /** The value, comment and metadata sealed together. */
    sealed: bytes().notNull(),
    fingerprint: bytes().notNull(),
    commitId: uuid().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.secretId, t.version] }),
    foreignKey({
      columns: [t.orgId, t.projectId, t.secretId],
      foreignColumns: [secrets.orgId, secrets.projectId, secrets.id],
    }).onDelete("cascade"),
    index().on(t.projectId, t.fingerprint),
  ],
);

export const commits = pgTable(
  "commits",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    environmentId: uuid().notNull(),
    number: bigint({ mode: "number" }).notNull(),
    message: text().notNull().default(""),
    actorKind: text().notNull(),
    actorId: text().notNull(),
    actorName: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.environmentId, t.number), inEnvironment(t)],
);

/** Where a secret was before and after. `null` means it was not there. */
export type Place = {
  folderId: string;
  path: string;
  name: string;
  version: number;
  tags: string[];
};

export const commitChanges = pgTable(
  "commit_changes",
  {
    orgId: org(),
    commitId: uuid()
      .notNull()
      .references(() => commits.id, { onDelete: "cascade" }),
    secretId: uuid().notNull(),
    ownerId: text(),
    before: jsonb().$type<Place>(),
    after: jsonb().$type<Place>(),
  },
  (t) => [primaryKey({ columns: [t.commitId, t.secretId] }), index().on(t.secretId)],
);

export const imports = pgTable(
  "imports",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    environmentId: uuid().notNull(),
    folderId: uuid().notNull(),
    sourceEnvironmentId: uuid()
      .notNull()
      .references(() => environments.id, { onDelete: "cascade" }),
    sourcePath: text().notNull(),
    position: integer().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.folderId, t.sourceEnvironmentId, t.sourcePath),
    foreignKey({
      columns: [t.orgId, t.environmentId, t.folderId],
      foreignColumns: [folders.orgId, folders.environmentId, folders.id],
    }).onDelete("cascade"),
    inProject(t),
  ],
);

export const tags = pgTable(
  "tags",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    name: text().notNull(),
    color: text().notNull().default("gray"),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.projectId, t.name), inProject(t)],
);

export type ValidationRule = {
  namePattern?: string;
  valuePattern?: string;
  prefix?: string;
  minLength?: number;
  maxLength?: number;
  forbidReuse?: boolean;
};

export const validationRules = pgTable(
  "validation_rules",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    name: text().notNull(),
    environments: text().array().notNull().default(sql`'{*}'::text[]`),
    path: text().notNull().default("/**"),
    names: text().notNull().default("*"),
    rule: jsonb().$type<ValidationRule>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [inProject(t)],
);

export const shares = pgTable(
  "shares",
  {
    id: id(),
    orgId: org(),
    kind: text().$type<"send" | "request">().notNull(),
    title: text().notNull().default(""),
    /** Sealed in the browser. The key is in the link and never comes here. */
    content: bytes(),
    passwordHash: text(),
    viewsLeft: integer(),
    membersOnly: boolean().notNull().default(false),
    createdBy: text().notNull(),
    expiresAt: time().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index().on(t.expiresAt),
    check("shares_kind", sql`${t.kind} in ('send','request')`),
    check("shares_views", sql`${t.viewsLeft} is null or ${t.viewsLeft} >= 0`),
  ],
);

/** Who has what on a project, for how long. An extra privilege is a grant with rules. */
export const grants = pgTable(
  "grants",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    principalKind: text().$type<"user" | "machine" | "group">().notNull(),
    principalId: text().notNull(),
    role: text(),
    rules: jsonb().$type<Rule[]>(),
    reason: text().notNull().default(""),
    startsAt: createdAt(),
    expiresAt: time(),
    requestId: uuid().unique(),
    createdBy: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    inProject(t),
    index().on(t.principalId),
    uniqueIndex("grants_one_role")
      .on(t.projectId, t.principalKind, t.principalId, t.role)
      .where(sql`role is not null and expires_at is null`),
    check("grants_role_or_rules", sql`num_nonnulls(${t.role}, ${t.rules}) = 1`),
    check("grants_kind", sql`${t.principalKind} in ('user','machine','group')`),
  ],
);

export type TemplateContent = {
  environments: { name: string; slug: string }[];
  groups: { slug: string; role: string }[];
  roles: { slug: string; name: string; description: string; rules: Rule[] }[];
  policies: {
    kind: "access" | "change";
    name: string;
    environments: string[];
    path: string;
    steps: PolicyStep[];
    breakGlass: boolean;
    maxHours: number | null;
  }[];
};
export type PolicyStep = { approvers: { kind: "user" | "group"; id: string }[]; needed: number };

export const projectTemplates = pgTable(
  "project_templates",
  {
    id: id(),
    orgId: org(),
    name: text().notNull(),
    description: text().notNull().default(""),
    content: jsonb().$type<TemplateContent>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.orgId, t.name)],
);

export type AutoRule =
  | { kind: "pagerduty"; schedule: string }
  | { kind: "jira"; site: string; statuses: string[] }
  | { kind: "servicenow"; site: string }
  | { kind: "webhook"; url: string };

export const policies = pgTable(
  "policies",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    kind: text().$type<"access" | "change">().notNull(),
    name: text().notNull(),
    environments: text().array().notNull(),
    path: text().notNull().default("/**"),
    steps: jsonb().$type<PolicyStep[]>().notNull(),
    breakGlass: boolean().notNull().default(false),
    maxHours: integer(),
    /** An outside system that may approve, and its sealed sign-in. */
    auto: jsonb().$type<AutoRule>(),
    sealed: bytes(),
    createdAt: createdAt(),
  },
  (t) => [inProject(t), check("policies_kind", sql`${t.kind} in ('access','change')`)],
);

export const requests = pgTable(
  "requests",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    policyId: uuid(),
    kind: text().$type<"access" | "change" | "certificate" | "signing">().notNull(),
    status: text()
      .$type<"open" | "approved" | "merged" | "refused" | "canceled" | "expired" | "outdated">()
      .notNull()
      .default("open"),
    /** The policy as it was when the request was made. */
    steps: jsonb().$type<PolicyStep[]>().notNull(),
    requesterKind: text().notNull(),
    requesterId: text().notNull(),
    requesterName: text().notNull(),
    reason: text().notNull().default(""),
    /** What is asked for. Values inside are sealed. */
    content: bytes().notNull(),
    summary: jsonb().$type<Record<string, unknown>>().notNull(),
    brokeGlass: boolean().notNull().default(false),
    ticket: text(),
    autoState: text().$type<"waiting" | "yes" | "no" | "unreachable">(),
    expiresAt: time().notNull(),
    closedAt: time(),
    createdAt: createdAt(),
  },
  (t) => [
    inProject(t),
    index().on(t.projectId, t.status),
    check(
      "requests_status",
      sql`${t.status} in ('open','approved','merged','refused','canceled','expired','outdated')`,
    ),
  ],
);

export const reviews = pgTable(
  "reviews",
  {
    orgId: org(),
    requestId: uuid()
      .notNull()
      .references(() => requests.id, { onDelete: "cascade" }),
    step: integer().notNull(),
    reviewerId: text().notNull(),
    reviewerName: text().notNull(),
    decision: text().$type<"approve" | "refuse">().notNull(),
    comment: text().notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.requestId, t.reviewerId] }),
    check("reviews_decision", sql`${t.decision} in ('approve','refuse')`),
  ],
);
