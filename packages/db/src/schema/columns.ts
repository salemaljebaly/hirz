import { sql } from "drizzle-orm";
import { customType, timestamp, uuid } from "drizzle-orm/pg-core";

export const bytes = customType<{ data: Buffer }>({ dataType: () => "bytea" });
/** Ids sort by creation time, so the newest page of any list is an index scan. */
export const id = () => uuid().primaryKey().default(sql`uuidv7()`);
export const time = () => timestamp({ withTimezone: true });
export const createdAt = () => time().notNull().defaultNow();
