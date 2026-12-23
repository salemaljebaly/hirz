import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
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
import { connections, gateways } from "./delivery";
import { kmsKeys } from "./keys";
import { type PolicyStep, projects } from "./projects";

const inProject = (t: { orgId: AnyPgColumn; projectId: AnyPgColumn }) =>
  foreignKey({ columns: [t.orgId, t.projectId], foreignColumns: [projects.orgId, projects.id] }).onDelete("cascade");

export type CertificateSubject = {
  commonName?: string | undefined;
  organization?: string | undefined;
  unit?: string | undefined;
  locality?: string | undefined;
  state?: string | undefined;
  country?: string | undefined;
};
export type CertificateRecords = {
  since: string;
  list: { name: string; type: "TXT" | "CNAME"; value: string; keep?: boolean | undefined }[];
  /** The connection that writes them. Without one a person does it. */
  by?: string | undefined;
};
/** Somebody who signs certificates: one of our own, or a service that we ask. What it signs with is in its versions. */
export const certificateAuthorities = pgTable(
  "certificate_authorities",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    name: text().notNull(),
    /** `outside` is signed by an authority that is not here. `service` is asked over its own API. */
    kind: text().$type<"root" | "intermediate" | "outside" | "service">().notNull(),
    parentId: uuid(),
    state: text().$type<"on" | "off">().notNull().default("on"),
    subject: jsonb().$type<CertificateSubject>().notNull(),
    keyKind: text().notNull(),
    days: integer().notNull(),
    pathLength: integer(),
    permitted: text().array().notNull().default([]),
    excluded: text().array().notNull().default([]),
    /** The newest one that signs. 0 while the first one waits for its certificate. */
    version: integer().notNull().default(0),
    nextRenewalAt: time(),
    /** For `service`: which one it is, over which connection, and what has to be said with every order. */
    service: text(),
    connectionId: uuid().references(() => connections.id),
    settings: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    /** Writes the records into DNS that it wants to see. Without one a person does it. */
    dnsConnectionId: uuid().references(() => connections.id),
    /** For how many days of the end people were told last. */
    toldDays: integer(),
    problem: text(),
    createdAt: createdAt(),
  },
  (t) => [
    inProject(t),
    foreignKey({ columns: [t.orgId, t.parentId], foreignColumns: [t.orgId, t.id] }),
    unique().on(t.projectId, t.name),
    unique().on(t.orgId, t.id),
    index().on(t.parentId),
    index().on(t.connectionId),
    index().on(t.dnsConnectionId),
    index().on(t.nextRenewalAt).where(sql`next_renewal_at is not null`),
  ],
);
export const authorityVersions = pgTable(
  "certificate_authority_versions",
  {
    authorityId: uuid().notNull(),
    orgId: uuid().notNull(),
    version: integer().notNull(),
    /**
     * The version whose key this one has too. A new certificate for the same key
     * is still the same signer to everybody who checks, so they share one list.
     */
    keyVersion: integer().notNull(),
    /** Which key of which authority has signed it, when that one is here too. */
    issuerId: uuid(),
    issuerKeyVersion: integer(),
    /** What an authority outside signs. Kept until its certificate is here. */
    request: text(),
    certificate: text(),
    /** Everybody above it, up to and with the root. */
    chain: text().notNull().default(""),
    sealed: bytes().notNull(),
    serial: text(),
    fingerprint: text(),
    startsAt: time(),
    endsAt: time(),
    revokedAt: time(),
    reason: text(),
    /** The list of what was taken back, as it was signed last. Its number only goes up. */
    listNumber: bigint({ mode: "number" }).notNull().default(0),
    list: bytes(),
    listEndsAt: time(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.authorityId, t.version] }),
    foreignKey({
      columns: [t.orgId, t.authorityId],
      foreignColumns: [certificateAuthorities.orgId, certificateAuthorities.id],
    }).onDelete("cascade"),
    unique().on(t.issuerId, t.serial),
    index().on(t.listEndsAt).where(sql`list is not null`),
  ],
);

/** What may be issued, by whom it is signed, and what is taken when nobody says otherwise. */
export const certificateProfiles = pgTable(
  "certificate_profiles",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    name: text().notNull(),
    description: text().notNull().default(""),
    authorityId: uuid().notNull(),
    /** Such as `shop.internal`, `10.0.0.0/8` or `@example.com`. Empty means whatever the authority may sign. */
    permitted: text().array().notNull().default([]),
    excluded: text().array().notNull().default([]),
    wildcards: boolean().notNull().default(false),
    /** The first one is taken when nobody says otherwise. */
    keyKinds: text().array().notNull(),
    usages: text().array().notNull(),
    days: integer().notNull(),
    maxDays: integer().notNull(),
    /** So many days before the end a new one is made. Empty means never by itself. */
    renewDays: integer(),
    /** Who has to say yes to each new certificate. Empty means nobody. */
    steps: jsonb().$type<PolicyStep[]>().notNull().default([]),
    createdAt: createdAt(),
  },
  (t) => [
    inProject(t),
    foreignKey({
      columns: [t.orgId, t.authorityId],
      foreignColumns: [certificateAuthorities.orgId, certificateAuthorities.id],
    }),
    unique().on(t.projectId, t.name),
    unique().on(t.orgId, t.id),
    index().on(t.authorityId),
  ],
);

/** One certificate through all its renewals. Each renewal is a version. */
export const certificates = pgTable(
  "certificates",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    /** Its first name, or its common name when it has none. */
    name: text().notNull(),
    names: text().array().notNull(),
    subject: jsonb().$type<CertificateSubject>().notNull(),
    usages: text().array().notNull(),
    profileId: uuid().references(() => certificateProfiles.id, { onDelete: "set null" }),
    authorityId: uuid().references(() => certificateAuthorities.id, { onDelete: "set null" }),
    /** The key for signing that it is for, when that is one of ours. */
    kmsKeyId: uuid().references(() => kmsKeys.id, { onDelete: "set null" }),
    /** How it came here: through which door, brought along, or found somewhere. */
    via: text().notNull(),
    /** Who asked for it. */
    ownerKind: text().notNull(),
    ownerId: text().notNull(),
    ownerName: text().notNull(),
    keyKind: text().notNull(),
    /** Whether the private key is here. Without it a renewal needs a new request from whoever has it. */
    hasKey: boolean().notNull(),
    days: integer().notNull(),
    renewDays: integer(),
    /** The newest one that is good. 0 until the first one is here. */
    version: integer().notNull().default(0),
    /** `ordering` asks a service, `failed` waits for a person. */
    state: text().$type<"on" | "ordering" | "failed" | "revoked">().notNull(),
    problem: text(),
    failures: integer().notNull().default(0),
    /** When it is renewed, or when an order is looked at again. */
    nextTryAt: time(),
    startsAt: time(),
    endsAt: time(),
    toldDays: integer(),
    createdAt: createdAt(),
  },
  (t) => [
    inProject(t),
    unique().on(t.orgId, t.id),
    index().on(t.projectId, t.endsAt),
    index().on(t.projectId, t.name),
    index().on(t.profileId),
    index().on(t.authorityId),
    index().on(t.kmsKeyId),
    index().on(t.nextTryAt).where(sql`next_try_at is not null`),
    index().on(t.endsAt),
  ],
);
export const certificateVersions = pgTable(
  "certificate_versions",
  {
    certificateId: uuid().notNull(),
    orgId: uuid().notNull(),
    version: integer().notNull(),
    authorityId: uuid().references(() => certificateAuthorities.id, { onDelete: "set null" }),
    /** Which key of the authority has signed it. */
    keyVersion: integer(),
    /** Which version of the key for signing it is for. */
    kmsVersion: integer(),
    /** What a service was asked to sign, and what it calls the order. */
    request: text(),
    reference: jsonb().$type<Record<string, unknown>>(),
    /** For how long it should be good, as the service was asked. */
    days: integer(),
    /** Set before the service is asked. Without a `reference` beside it nobody knows whether that arrived. */
    askedAt: time(),
    /** Somebody works on it until then. */
    busyUntil: time(),
    /** When there is something to do at the service again: to fetch it, to take it back, or to clean up. */
    tryAt: time(),
    tries: integer().notNull().default(0),
    failedAt: time(),
    problem: text(),
    /** What the service wants to see in DNS. */
    records: jsonb().$type<CertificateRecords>(),
    certificate: text(),
    chain: text().notNull().default(""),
    sealed: bytes(),
    serial: text(),
    fingerprint: text(),
    startsAt: time(),
    endsAt: time(),
    revokedAt: time(),
    reason: text(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.certificateId, t.version] }),
    foreignKey({ columns: [t.orgId, t.certificateId], foreignColumns: [certificates.orgId, certificates.id] }).onDelete(
      "cascade",
    ),
    unique().on(t.authorityId, t.serial),
    index().on(t.orgId, t.fingerprint),
    index().on(t.tryAt).where(sql`try_at is not null`),
    index().on(t.authorityId, t.keyVersion).where(sql`revoked_at is not null`),
  ],
);

/** A program that gets certificates over a protocol of its own, by the rules of one profile. */
export const certificateClients = pgTable(
  "certificate_clients",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    profileId: uuid().notNull(),
    name: text().notNull(),
    kind: text().$type<"acme" | "est" | "scep" | "windows">().notNull(),
    settings: jsonb().$type<{ open?: boolean; prove?: boolean }>().notNull().default({}),
    /** What it proves itself with. Some protocols calculate with it, so a hash is not enough. */
    sealed: bytes().notNull(),
    /** For SCEP: the certificate of the key that its messages are locked to. The key itself is beside it. */
    receiver: jsonb().$type<{ certificate: string; authority: string; keyVersion: number; endsAt: string }>(),
    receiverSealed: bytes(),
    /** Why it got nothing the last time. Most programs do not say it where a person looks. */
    problem: text(),
    problemAt: time(),
    lastUsedAt: time(),
    createdAt: createdAt(),
  },
  (t) => [
    inProject(t),
    foreignKey({
      columns: [t.orgId, t.profileId],
      foreignColumns: [certificateProfiles.orgId, certificateProfiles.id],
    }).onDelete("cascade"),
    unique().on(t.projectId, t.name),
    unique().on(t.orgId, t.id),
    index().on(t.profileId),
  ],
);
/** Whoever registered over ACME: a key, and nothing else that we know. */
export const acmeAccounts = pgTable(
  "acme_accounts",
  {
    id: id(),
    orgId: uuid().notNull(),
    clientId: uuid().notNull(),
    thumbprint: text().notNull(),
    key: jsonb().$type<Record<string, unknown>>().notNull(),
    contact: text().array().notNull().default([]),
    state: text().$type<"valid" | "deactivated">().notNull().default("valid"),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.orgId, t.clientId],
      foreignColumns: [certificateClients.orgId, certificateClients.id],
    }).onDelete("cascade"),
    unique().on(t.clientId, t.thumbprint),
    unique().on(t.orgId, t.id),
  ],
);
/** What has to be proven for one name of an order. */
export type NameProof = {
  name: string;
  state: "pending" | "valid" | "invalid" | "deactivated";
  token: string;
  /** Which way was taken, when, and what was wrong. */
  way?: string;
  at?: string;
  problem?: string;
};
/** One wish of a client, from the first word to the certificate. */
/** Where this project looks for certificates that nobody has written down. */
export const certificateSearches = pgTable(
  "certificate_searches",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    name: text().notNull(),
    kind: text().$type<"network" | "kubernetes" | "server">().notNull(),
    settings: jsonb().$type<Record<string, unknown>>().notNull(),
    gatewayId: uuid().references(() => gateways.id),
    connectionId: uuid().references(() => connections.id),
    everyHours: integer(),
    nextRunAt: time(),
    /** Somebody is looking until then. After that they were killed, and somebody else may begin. */
    busyUntil: time(),
    lastRunAt: time(),
    looked: integer().notNull().default(0),
    problem: text(),
    createdAt: createdAt(),
  },
  (t) => [
    inProject(t),
    unique().on(t.projectId, t.name),
    unique().on(t.orgId, t.id),
    index().on(t.gatewayId),
    index().on(t.connectionId),
    index().on(t.nextRunAt).where(sql`next_run_at is not null`),
  ],
);
/** Which version of a certificate is where. */
export const certificatePlaces = pgTable(
  "certificate_places",
  {
    id: id(),
    orgId: uuid().notNull(),
    searchId: uuid().notNull(),
    certificateId: uuid().notNull(),
    version: integer().notNull(),
    place: text().notNull(),
    /** The name that was asked for. Empty when none was. */
    serverName: text().notNull().default(""),
    firstSeenAt: time().notNull().defaultNow(),
    lastSeenAt: time().notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.orgId, t.searchId],
      foreignColumns: [certificateSearches.orgId, certificateSearches.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.certificateId, t.version],
      foreignColumns: [certificateVersions.certificateId, certificateVersions.version],
    }).onDelete("cascade"),
    unique().on(t.searchId, t.place, t.serverName, t.certificateId, t.version),
    index().on(t.certificateId, t.version),
  ],
);

export const certificateOrders = pgTable(
  "certificate_orders",
  {
    id: id(),
    orgId: uuid().notNull(),
    clientId: uuid().notNull(),
    accountId: uuid(),
    /** What the client calls it, for protocols where it does. */
    reference: text(),
    /** The certificate that it takes the place of, as the client named it. */
    replaces: text(),
    names: text().array().notNull(),
    proofs: jsonb().$type<NameProof[]>().notNull().default([]),
    state: text().$type<"open" | "waiting" | "done" | "failed">().notNull(),
    /** Somebody has to say yes first. */
    requestId: uuid(),
    certificateId: uuid().references(() => certificates.id, { onDelete: "set null" }),
    version: integer(),
    problem: text(),
    expiresAt: time().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.orgId, t.clientId],
      foreignColumns: [certificateClients.orgId, certificateClients.id],
    }).onDelete("cascade"),
    foreignKey({ columns: [t.orgId, t.accountId], foreignColumns: [acmeAccounts.orgId, acmeAccounts.id] }).onDelete(
      "cascade",
    ),
    unique().on(t.clientId, t.reference),
    index().on(t.accountId),
    index().on(t.requestId),
    index().on(t.certificateId),
    index().on(t.expiresAt),
  ],
);

/** What we have put somewhere, and how to know it again there. */
export type PlacedCertificate = {
  version: number;
  /** What the other side calls it. */
  ref: Record<string, unknown>;
  print: string;
  sha1: string;
  serial: string;
  endsAt: string;
  /** Since then it is the one that is shown there. */
  usedAt?: string | undefined;
};
/** A place that gets a certificate, and every renewal of it. */
export const certificateDeliveries = pgTable(
  "certificate_deliveries",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    certificateId: uuid().notNull(),
    connectionId: uuid().notNull(),
    kind: text().notNull(),
    settings: jsonb().$type<Record<string, unknown>>().notNull(),
    sealed: bytes(),
    /** The same text for two that would push each other out. */
    place: text().notNull(),
    /** Where to look whether it is served. */
    address: text(),
    state: text().$type<"waiting" | "running" | "there" | "trying" | "stuck">().notNull().default("waiting"),
    problem: text(),
    /** The one that is there last, and before it those that could not be taken away yet. */
    placed: jsonb().$type<PlacedCertificate[]>().notNull().default([]),
    /** A certificate of others that is there now may go. This holds until the next one has arrived. */
    replaces: boolean().notNull().default(false),
    busyUntil: time(),
    failures: integer().notNull().default(0),
    /** Since when people know that it fails. They hear about it once, and once more when it is over. */
    reportedAt: time(),
    nextTryAt: time(),
    deliveredAt: time(),
    checkedAt: time(),
    createdAt: createdAt(),
  },
  (t) => [
    inProject(t),
    foreignKey({ columns: [t.orgId, t.certificateId], foreignColumns: [certificates.orgId, certificates.id] }).onDelete(
      "cascade",
    ),
    foreignKey({ columns: [t.orgId, t.connectionId], foreignColumns: [connections.orgId, connections.id] }),
    unique().on(t.orgId, t.place),
    index().on(t.projectId),
    index().on(t.certificateId),
    index().on(t.connectionId),
    index().on(t.nextTryAt).where(sql`next_try_at is not null`),
  ],
);
