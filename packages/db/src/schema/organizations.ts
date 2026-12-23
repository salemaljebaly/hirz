import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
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

export type Attributes = Record<string, string>;
export type OrganizationSettings = {
  requireSecondFactor?: boolean;
  allowedNetworks?: string[];
  auditRetentionDays?: number;
  sharing?: { maxDays: number; external: boolean };
};

export type OrganizationState = "open" | "suspended" | "closed";
export const organizations = pgTable(
  "organizations",
  {
    id: id(),
    parentId: uuid().references((): AnyPgColumn => organizations.id, { onDelete: "restrict" }),
    name: text().notNull(),
    slug: text().notNull().unique(),
    timeZone: text().notNull().default("UTC"),
    settings: jsonb().$type<OrganizationSettings>().notNull().default({}),
    /** `suspended` by whoever runs the server, `closed` by its owner. A closed one is deleted after thirty days. */
    state: text().$type<OrganizationState>().notNull().default("open"),
    stateReason: text(),
    stateSince: time(),
    createdAt: createdAt(),
  },
  (t) => [check("organizations_state", sql`${t.state} in ('open','suspended','closed')`)],
);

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
    /** Hashes of codes that let an owner in when the outside system does not work. Each is used once. */
    recovery: text().array().notNull().default(sql`'{}'::text[]`),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.orgId, t.domain),
    uniqueIndex("domains_verified_once").on(t.domain).where(sql`verified_at is not null`),
    check("domains_lower", sql`${t.domain} = lower(${t.domain})`),
  ],
);

export type SignInKind = "oidc" | "saml" | "ldap";
export type GroupMap = { from: string; group: string }[];
/** An outside system that says who somebody is. */
export const signInConnections = pgTable(
  "sign_in_connections",
  {
    id: id(),
    orgId: org(),
    kind: text().$type<SignInKind>().notNull(),
    name: text().notNull(),
    settings: jsonb().$type<Record<string, unknown>>().notNull(),
    sealed: bytes(),
    /** The role of somebody who comes in this way for the first time. */
    role: text().notNull(),
    groups: jsonb().$type<GroupMap>().notNull().default([]),
    disabledAt: time(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.orgId, t.name), check("sign_in_connections_kind", sql`${t.kind} in ('oidc','saml','ldap')`)],
);

/** Who somebody at the outside system is here. Their name there never changes; their email may. */
export const signInIdentities = pgTable(
  "sign_in_identities",
  {
    orgId: org(),
    connectionId: uuid()
      .notNull()
      .references(() => signInConnections.id, { onDelete: "cascade" }),
    subject: text().notNull(),
    userId: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.connectionId, t.subject] }), index().on(t.userId)],
);

/** A browser on its way to an outside system and back. Only the system role sees it, and it is used once. */
export const signInRequests = pgTable("sign_in_requests", {
  state: text().primaryKey(),
  connectionId: uuid()
    .notNull()
    .references(() => signInConnections.id, { onDelete: "cascade" }),
  /** Ties the answer to the browser that asked. */
  browser: text().notNull(),
  details: jsonb().$type<Record<string, string>>().notNull(),
  returnTo: text().notNull(),
  expiresAt: time().notNull(),
});

/** A system that tells us who works here, before they sign in: SCIM, or the teams of GitHub. */
export const directories = pgTable(
  "directories",
  {
    id: id(),
    orgId: org(),
    kind: text().$type<"scim" | "github">().notNull(),
    name: text().notNull(),
    /** For SCIM: the hash of the token its messages carry. */
    tokenHash: text().unique(),
    hint: text(),
    settings: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    sealed: bytes(),
    role: text().notNull(),
    lastSeenAt: time(),
    lastError: text(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.orgId, t.name)],
);

export const directoryPeople = pgTable(
  "directory_people",
  {
    id: id(),
    orgId: org(),
    directoryId: uuid()
      .notNull()
      .references(() => directories.id, { onDelete: "cascade" }),
    userId: text().notNull(),
    userName: text().notNull(),
    externalId: text(),
    active: boolean().notNull().default(true),
    /** What the other system sent, so it reads back what it wrote. */
    resource: jsonb().$type<Record<string, unknown>>().notNull(),
    createdAt: createdAt(),
    updatedAt: time().notNull().defaultNow(),
  },
  (t) => [unique().on(t.directoryId, t.userName), unique().on(t.directoryId, t.userId)],
);
