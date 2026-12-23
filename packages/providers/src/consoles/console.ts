import type { AccountKind, AccountSettings } from "@hirz/contracts";
import type { Reach } from "../databases/sql";
import type { Fetch } from "../http";

/** What one statement brought. Everything is text, as a person reads it. */
export type Table = {
  columns: string[];
  rows: (string | null)[][];
  /** How many rows were changed, where the database says so. */
  changed: number | null;
  /** There were more rows than anybody asked for. */
  more: boolean;
};
/** One connection that stays open, so a transaction and a setting last until somebody ends them. */
export type Console = { run(text: string, most: number): Promise<Table[]>; close(): Promise<unknown> };
export type ConsoleLogin = { username: string; password: string };
export type Road = { reach: Reach; send: Fetch };
export type Opens<K extends AccountKind> = (
  settings: AccountSettings<K>,
  login: ConsoleLogin,
  road: Road,
) => Promise<Console>;

/** A minute is long for somebody who waits in front of it. */
export const patience = 60_000;
export const shown = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Uint8Array) return `\\x${Buffer.from(value).toString("hex")}`;
  return typeof value === "object" ? JSON.stringify(value) : String(value);
};
/** Rows with names, as tables. A name that comes later than the first row counts too. */
export function tableOf(rows: Record<string, unknown>[], most: number, changed: number | null = null): Table {
  const kept = rows.slice(0, most);
  const columns = [...new Set(kept.flatMap((row) => Object.keys(row)))];
  return {
    columns,
    rows: kept.map((row) => columns.map((name) => shown(row[name]))),
    changed,
    more: rows.length > most,
  };
}
