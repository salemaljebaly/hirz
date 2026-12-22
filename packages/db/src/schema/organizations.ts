import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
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

export type Attributes = Record<string, string>;
export type OrganizationSettings = {
  requireSecondFactor?: boolean;
  allowedNetworks?: string[];
  auditRetentionDays?: number;
  sharing?: { maxDays: number; external: boolean };
};

export const organizations = pgTable("organizations", {
  id: id(),
  parentId: uuid().references((): AnyPgColumn => organizations.id, { onDelete: "restrict" }),
  name: text().notNull(),
  slug: text().notNull().unique(),
  timeZone: text().notNull().default("UTC"),
  settings: jsonb().$type<OrganizationSettings>().notNull().default({}),
  createdAt: createdAt(),
});

const org = () =>
  uuid()
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" });

export const organizationKeys = pgTable(
  "organization_keys",
  {
    orgId: org(),
    version: integer().notNull(),
    rootKeyId: text().notNull(),
    wrapped: bytes().notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.version] })],
);

export const members = pgTable(
  "members",
  {
    id: id(),
    orgId: org(),
    userId: text().notNull(),
    role: text().notNull(),
    attributes: jsonb().$type<Attributes>().notNull().default({}),
    suspendedAt: time(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.orgId, t.userId), index().on(t.userId)],
);

export const invitations = pgTable(
  "invitations",
  {
    id: id(),
    orgId: org(),
    email: text().notNull(),
    role: text().notNull(),
    tokenHash: text().notNull().unique(),
    invitedBy: text().notNull(),
    expiresAt: time().notNull(),
    acceptedAt: time(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("invitations_open_email").on(t.orgId, t.email).where(sql`accepted_at is null`),
    check("invitations_email_lower", sql`${t.email} = lower(${t.email})`),
  ],
);

export type Rule = {
  effect: "allow" | "deny";
  actions: string[];
  environments?: string[];
  paths?: string[];
  names?: string[];
  tags?: string[];
};

/** Roles made by the customer. The built-in ones are in `@hirz/permissions`. */
export const roles = pgTable(
  "roles",
  {
    id: id(),
    orgId: org(),
    scope: text().$type<"organization" | "project">().notNull(),
    slug: text().notNull(),
    name: text().notNull(),
    description: text().notNull().default(""),
    rules: jsonb().$type<Rule[]>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.orgId, t.scope, t.slug), check("roles_scope", sql`${t.scope} in ('organization','project')`)],
);

export const groups = pgTable(
  "groups",
  {
    id: id(),
    orgId: org(),
    name: text().notNull(),
    slug: text().notNull(),
    role: text(),
    externalId: text(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.orgId, t.slug), unique().on(t.orgId, t.id)],
);

export type PrincipalKind = "user" | "machine" | "group";

export const groupMembers = pgTable(
  "group_members",
  {
    orgId: org(),
    groupId: uuid().notNull(),
    principalKind: text().$type<"user" | "machine">().notNull(),
    principalId: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.groupId, t.principalKind, t.principalId] }),
    foreignKey({
      columns: [t.orgId, t.groupId],
      foreignColumns: [groups.orgId, groups.id],
    }).onDelete("cascade"),
    index().on(t.principalId),
    check("group_members_kind", sql`${t.principalKind} in ('user','machine')`),
  ],
);

export const domains = pgTable(
  "domains",
  {
    id: id(),
    orgId: org(),
    domain: text().notNull(),
    challenge: text().notNull(),
    verifiedAt: time(),
    enforceSso: text().$type<"off" | "on">().notNull().default("off"),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.orgId, t.domain),
    uniqueIndex("domains_verified_once").on(t.domain).where(sql`verified_at is not null`),
    check("domains_lower", sql`${t.domain} = lower(${t.domain})`),
  ],
);
