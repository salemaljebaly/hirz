import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { bytes, createdAt, id, time } from "./columns";
import { projects } from "./projects";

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
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.projectId], foreignColumns: [projects.orgId, projects.id] }).onDelete("cascade"),
    unique().on(t.projectId, t.name),
    unique().on(t.orgId, t.id),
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
