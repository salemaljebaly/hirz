import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { connect, type Database } from "./client";
import { testDatabase } from "./testing";

let database: Awaited<ReturnType<typeof testDatabase>>;
let db: Database;
beforeAll(async () => {
  database = await testDatabase();
  db = connect(database.url, "system", 1);
});
afterAll(async () => {
  await db.$client.end();
  await database.drop();
});
const kill = () =>
  database.admin(
    "select pg_terminate_backend(pid) from pg_stat_activity where usename = current_user and application_name = 'hirz-system' and datname = current_database()",
  );

test("a database that goes away in the middle takes no connection with it", async () => {
  for (const at of ["begin", "commit"] as const) {
    const client = await db.$client.connect();
    const ask: (...given: any[]) => any = client.query;
    // The connection breaks exactly there, once.
    client.query = ((...given: [any]) => {
      const text = typeof given[0] === "string" ? given[0] : given[0].text;
      if (text !== at) return ask.apply(client, given);
      client.query = ask;
      return kill().then(() => ask.apply(client, given));
    }) as typeof client.query;
    client.release();
    expect(await db.transaction((tx) => tx.execute(sql`select 1`)).catch(() => "refused")).toBe("refused");
    // There is only one, so this waits forever when it was not given back.
    const { rows } = await db.transaction((tx) => tx.execute(sql`select 2 as two`));
    expect(rows).toEqual([{ two: 2 }]);
  }
});
test("whoever refuses something in a transaction gets their own error, and nothing stays", async () => {
  await db.execute(sql`create temporary table kept (id int)`);
  const own = new Error("No.");
  const work = db.transaction(async (tx) => {
    await tx.execute(sql`insert into kept values (1)`);
    throw own;
  });
  expect(await work.catch((error) => error)).toBe(own);
  expect((await db.execute(sql`select * from kept`)).rows).toEqual([]);
});
