import { Client, Query } from "pg";
import { tlsOf } from "../databases/sql";
import { type Opens, patience, type Table } from "./console";

/** Speaks to PostgreSQL and to CockroachDB, which has the same language. */
export const postgresConsole: Opens<"postgresql" | "cockroachdb"> = async (settings, login, { reach }) => {
  const { host, port, database } = settings;
  const client = new Client({
    ...(await reach(host, port)),
    ...{ user: login.username, password: login.password, database },
    ssl: tlsOf(settings, host) ?? false,
    connectionTimeoutMillis: 10_000,
    application_name: "hirz",
    // Everything as the database wrote it.
    types: { getTypeParser: () => (value: unknown) => value } as never,
  });
  client.on("error", () => undefined);
  await client.connect();
  return {
    close: () => client.end(),
    run: (text, most) =>
      new Promise((done, fail) => {
        type Named = { fields: { name: string }[]; rowCount: number | null; command: string };
        /** One for each statement. The driver has an object for each of them. */
        const found = new Map<Named, Table>();
        const of = (result: Named) => {
          const columns = result.fields.map(({ name }) => name);
          const table = found.get(result) ?? { columns, rows: [], changed: null, more: false };
          found.set(result, table);
          return table;
        };
        const query = new Query({ text, rowMode: "array" } as never) as unknown as {
          on(event: string, listener: (...args: never[]) => void): void;
        };
        const timer = setTimeout(() => {
          fail(new Error("It took longer than a minute."));
          void client.end();
        }, patience);
        // Each row is looked at and let go, so a table of any size takes no memory.
        query.on("row", (row: (string | null)[], result: Named) => {
          const table = of(result);
          if (table.rows.length < most) table.rows.push(row);
          else table.more = true;
        });
        query.on("end", (results: Named | Named[]) => {
          clearTimeout(timer);
          done(
            [results].flat().map((result) => {
              const table = of(result);
              return table.columns.length ? table : { ...table, changed: result.rowCount };
            }),
          );
        });
        query.on("error", (error: Error) => {
          clearTimeout(timer);
          fail(error);
        });
        client.query(query as never);
      }),
  };
};
