import { afterAll, beforeAll, expect, test } from "bun:test";
import { inOrganization } from "@hirz/db";
import { testDatabase } from "@hirz/db/testing";
import { sql } from "drizzle-orm";
import "../support/time";

let db: Awaited<ReturnType<typeof testDatabase>>;
let tables: string[];
const a = Bun.randomUUIDv7();
const b = Bun.randomUUIDv7();

beforeAll(async () => {
  db = await testDatabase();
  const found = await db.system.execute<{ name: string }>(
    sql`select table_name as name from information_schema.columns where table_schema = 'public' and column_name = 'org_id' order by 1`,
  );
  tables = found.rows.map((row) => row.name);
  await db.system.execute(sql`insert into organizations (id, name, slug) values (${a}, 'A', 'a'), (${b}, 'B', 'b')`);
  // One row per organisation in every table, whatever its columns are.
  const owner = new (await import("pg")).Client({ connectionString: db.url });
  await owner.connect();
  await owner.query("set session_replication_role = replica");
  for (const table of tables) {
    const columns = await owner.query(
      `select a.attname as name, format_type(a.atttypid, a.atttypmod) as type from pg_attribute a
       left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
       where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped and a.attnotnull and d.oid is null and a.attidentity = '' and a.attname <> 'org_id'`,
      [table],
    );
    const checks = await owner.query(
      "select conname from pg_constraint where conrelid = $1::regclass and contype = 'c'",
      [table],
    );
    for (const { conname } of checks.rows) await owner.query(`alter table ${table} drop constraint "${conname}"`);
    const example = (type: string, org: string) =>
      type === "uuid"
        ? `'${org}'`
        : type === "bytea"
          ? `'\\x${org.replaceAll("-", "")}'`
          : type.startsWith("timestamp") || type === "date"
            ? "now()"
            : type === "jsonb"
              ? "'{}'"
              : type.endsWith("[]")
                ? "'{}'"
                : /int/.test(type)
                  ? "1"
                  : type === "boolean"
                    ? "false"
                    : `'${org}'`;
    for (const org of [a, b]) {
      const names = ["org_id", ...columns.rows.map((c) => `"${c.name}"`)];
      const values = [`'${org}'`, ...columns.rows.map((c) => example(c.type, org))];
      await owner.query(`insert into ${table} (${names.join(", ")}) values (${values.join(", ")})`);
    }
  }
  await owner.end();
}, 60_000);
afterAll(() => db.drop());

test("with no tenant set, every tenant table returns zero rows", async () => {
  expect(tables.length).toBeGreaterThan(30);
  for (const table of [...tables, "organizations"]) {
    const { rows } = await db.app.execute(sql.raw(`select 1 from ${table}`));
    expect({ table, rows: rows.length }).toEqual({ table, rows: 0 });
  }
});

test("as organisation A, reading, updating and deleting a row of organisation B affects zero rows", async () => {
  for (const table of tables) {
    const seen = await inOrganization(db.app, a, (tx) =>
      tx.execute<{ org_id: string }>(sql.raw(`select org_id from ${table}`)),
    );
    expect({ table, orgs: seen.rows.map((r) => r.org_id) }).toEqual({ table, orgs: [a] });
    const attempt = (statement: string) =>
      inOrganization(db.app, a, async (tx) => (await tx.execute(sql.raw(statement))).rowCount).catch((error) => {
        // A table that refuses the statement altogether is stricter still.
        if (/permission denied/.test(String(error.cause ?? error))) return 0;
        throw error;
      });
    expect({
      table,
      n: await attempt(`update ${table} set org_id = org_id where org_id = '${b}'`),
    }).toEqual({ table, n: 0 });
    expect({ table, n: await attempt(`delete from ${table} where org_id = '${b}'`) }).toEqual({
      table,
      n: 0,
    });
  }
});

test("a row cannot be moved or written into another organisation", async () => {
  for (const table of tables) {
    const move = inOrganization(db.app, a, (tx) => tx.execute(sql.raw(`update ${table} set org_id = '${b}'`)));
    const message = await move.then(
      () => "it was allowed",
      (error) => String(error.cause ?? error),
    );
    expect({
      table,
      refused: /row-level security|permission denied/.test(message),
      message,
    }).toMatchObject({ table, refused: true });
  }
});

test("every table has row-level security and a policy for each role", async () => {
  const { rows } = await db.system.execute<{ name: string; on: boolean; policies: string }>(sql`
    select c.relname as name, c.relrowsecurity as on, count(p.*) as policies from pg_class c
    left join pg_policy p on p.polrelid = c.oid
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p') group by 1, 2`);
  for (const row of rows) expect(row).toMatchObject({ on: true, policies: "2" });
});

test("the setting ends with the transaction and does not reach the next user of the connection", async () => {
  await inOrganization(db.app, a, async () => {});
  for (let i = 0; i < 20; i++) {
    expect((await db.app.execute(sql`select current_org() as org`)).rows[0]!.org).toBeNull();
  }
});

test("every tenant table goes with its organisation, and none holds another back", async () => {
  const { rows } = await db.system.execute<{ name: string }>(sql`
    with recursive gone as (
      select 'public.organizations'::regclass::oid as id
      union select k.conrelid from pg_constraint k join gone on k.confrelid = gone.id where k.contype = 'f' and k.confdeltype = 'c'
    ) select c.relname as name from gone join pg_class c on c.oid = gone.id`);
  const gone = new Set(rows.map((row) => row.name));
  // Invoices stay for the books, without the organisation. They hold no secret and nobody else can see them.
  expect(tables.filter((table) => !gone.has(table))).toEqual(["invoices"]);
  // `restrict` is checked at once, before what points there is deleted too.
  const { rows: holding } = await db.system.execute(sql`select conname from pg_constraint
    where contype = 'f' and confdeltype = 'r' and confrelid <> 'public.organizations'::regclass`);
  expect(holding).toEqual([]);
});
