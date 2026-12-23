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
  uuid,
} from "drizzle-orm/pg-core";
import { bytes, createdAt, id, time } from "./columns";
import { type PolicyStep, projects, requests } from "./projects";

/** A database or a storage system that asks for its keys in the protocol KMIP. It sees the keys that it made and no others. */
export const kmipClients = pgTable(
  "kmip_clients",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    name: text().notNull(),
    lastUsedAt: time(),
    lastAddress: text(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.projectId], foreignColumns: [projects.orgId, projects.id] }).onDelete("cascade"),
    unique().on(t.projectId, t.name),
    unique().on(t.orgId, t.id),
  ],
);
/** What a client proves itself with. A new one is given out before the old one ends, so both work for a while. */
export const kmipCertificates = pgTable(
  "kmip_certificates",
  {
    /** SHA-256 of the certificate. The private key was shown once and is not here. */
    fingerprint: text().primaryKey(),
    clientId: uuid().notNull(),
    orgId: uuid().notNull(),
    expiresAt: time().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.clientId], foreignColumns: [kmipClients.orgId, kmipClients.id] }).onDelete(
      "cascade",
    ),
    index().on(t.clientId),
  ],
);
/** What the client said about its key, and what became of it, in the words of the protocol. */
export type KmipRecord = {
  /** Each value is one item of the protocol as base64. */
  attributes: { name: string; value: string }[];
  bits: number;
  /** Until then it is only made, and after the second it only opens what is there. */
  activatesAt?: string;
  deactivatesAt?: string;
  compromisedAt?: string;
  compromiseOccurredAt?: string;
  reason?: { code: number; message?: string };
  changedAt: string;
};

/** A key that others encrypt or sign with through us. The material is in its versions. */
export const kmsKeys = pgTable(
  "kms_keys",
  {
    id: id(),
    orgId: uuid().notNull(),
    projectId: uuid().notNull(),
    name: text().notNull(),
    description: text().notNull().default(""),
    kind: text().notNull(),
    state: text().$type<"on" | "off">().notNull().default("on"),
    exportable: boolean().notNull().default(false),
    /** The newest version. */
    version: integer().notNull().default(1),
    rotateDays: integer(),
    nextRotationAt: time(),
    removeAt: time(),
    kmipClientId: uuid().references(() => kmipClients.id, { onDelete: "set null" }),
    kmip: jsonb().$type<KmipRecord>(),
    /** Who says yes before it signs. Whoever may sign and has no permit is refused. */
    approval: jsonb().$type<PolicyStep[]>().notNull().default([]),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.projectId], foreignColumns: [projects.orgId, projects.id] }).onDelete("cascade"),
    unique().on(t.projectId, t.name),
    unique().on(t.orgId, t.id),
    index().on(t.kmipClientId),
    index().on(t.nextRotationAt).where(sql`next_rotation_at is not null and remove_at is null`),
    index().on(t.removeAt).where(sql`remove_at is not null`),
    check("rotates", sql`(rotate_days is null) = (next_rotation_at is null)`),
  ],
);
export const kmsVersions = pgTable(
  "kms_versions",
  {
    keyId: uuid().notNull(),
    orgId: uuid().notNull(),
    version: integer().notNull(),
    state: text().$type<"on" | "off">().notNull().default("on"),
    origin: text().$type<"made" | "imported">().notNull().default("made"),
    /** The key itself, sealed with the key of the project. */
    sealed: bytes().notNull(),
    publicKey: bytes(),
    uses: bigint({ mode: "number" }).notNull().default(0),
    lastUsedAt: time(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.keyId, t.version] }),
    foreignKey({ columns: [t.orgId, t.keyId], foreignColumns: [kmsKeys.orgId, kmsKeys.id] }).onDelete("cascade"),
    // The sweep looks for the few that were used very often.
    index().on(t.uses).where(sql`uses > 1000000000`),
  ],
);
/** A yes to sign with a key: for one person or machine, some signatures and some hours. */
export const signingPermits = pgTable(
  "signing_permits",
  {
    id: id(),
    orgId: uuid().notNull(),
    keyId: uuid().notNull(),
    requestId: uuid().references(() => requests.id, { onDelete: "set null" }),
    principalKind: text().$type<"user" | "machine">().notNull(),
    principalId: text().notNull(),
    principalName: text().notNull(),
    reason: text().notNull(),
    signatures: integer().notNull(),
    used: integer().notNull().default(0),
    endsAt: time().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.keyId], foreignColumns: [kmsKeys.orgId, kmsKeys.id] }).onDelete("cascade"),
    index().on(t.keyId, t.principalId),
    index().on(t.requestId),
    check("not_too_many", sql`used between 0 and signatures`),
  ],
);
