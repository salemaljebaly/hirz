import { testDatabaseUrl } from "@hirz/config";
import { Client } from "pg";
import { connect, type Database } from "./client";
import { migrateDatabase } from "./migrate";

/** A new, empty and migrated database for one test file. */
export async function testDatabase(after: Parameters<typeof migrateDatabase>[1] = []) {
  const name = `test_${crypto.randomUUID().replaceAll("-", "")}`;
  await admin(`create database ${name}`);
  const url = new URL(testDatabaseUrl());
  url.pathname = `/${name}`;
  await migrateDatabase(url.href, after);
  const open: Database[] = [];
  const as = (role: "app" | "system") => {
    const db = connect(url.href, role);
    open.push(db);
    return db;
  };
  return {
    url: url.href,
    app: as("app"),
    system: as("system"),
    /** As the owner of the tables, for what no role of the product may do. */
    admin: (statement: string) => admin(statement, url.href),
    async drop() {
      await Promise.all(open.map((db) => db.$client.end()));
      await admin(`drop database if exists ${name} with (force)`);
    },
  };
}

async function admin(statement: string, connectionString = testDatabaseUrl()) {
  const client = new Client({ connectionString });
  await client.connect();
  try {
    // Two files that start together both copy the template database.
    for (let attempt = 0; ; attempt++) {
      try {
        await client.query(statement);
        return;
      } catch (error) {
        if ((error as { code?: string }).code !== "55006" || attempt > 50) throw error;
        await Bun.sleep(100);
      }
    }
  } finally {
    await client.end();
  }
}
