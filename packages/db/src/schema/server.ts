import { sql } from "drizzle-orm";
import { boolean, check, index, jsonb, pgTable, text } from "drizzle-orm/pg-core";
import { bytes, createdAt, id, time } from "./columns";

/** What the server as a whole says about a person. Only the system role sees it. */
export const serverPeople = pgTable(
  "server_people",
  {
    userId: text().primaryKey(),
    /** Runs the server: its organisations and its people, and never their secrets. */
    administrator: boolean().notNull().default(false),
    blockedAt: time(),
    createdAt: createdAt(),
  },
  (t) => [check("server_people_one", sql`not (${t.administrator} and ${t.blockedAt} is not null)`)],
);

/** What the people who run the server did, across organisations. Only the system role sees it. */
export const serverEvents = pgTable(
  "server_events",
  {
    id: id(),
    actorId: text().notNull(),
    actorName: text().notNull(),
    action: text().notNull(),
    target: text(),
    details: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    ip: text().notNull(),
    at: createdAt(),
  },
  (t) => [index().on(t.at)],
);

/** An authority that signs certificates for the server as a whole. The root key opens it. Only the system role sees it. */
export const serverAuthorities = pgTable("server_authorities", {
  name: text().primaryKey(),
  certificate: text().notNull(),
  /** The private key, sealed with a key of its own, which the root key has wrapped. */
  sealed: bytes().notNull(),
  wrapped: bytes().notNull(),
  rootKeyId: text().notNull(),
  createdAt: createdAt(),
});
