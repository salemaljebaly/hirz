import { type Opens, patience, shown, type Table } from "./console";

type Column = { colName: string };
export const mssqlConsole: Opens<"mssql"> = async (settings, { username, password }, { reach }) => {
  const { Connection, Request } = await import("tedious");
  const { host, port, database } = settings;
  const at = await reach(host, port);
  const connection = new Connection({
    server: at.host,
    authentication: { type: "default", options: { userName: username, password } },
    options: {
      ...{ port: at.port, database, serverName: host, appName: "hirz" },
      encrypt: settings.tls !== "off",
      trustServerCertificate: settings.tls !== "verify",
      ...(settings.ca && { cryptoCredentialsDetails: { ca: settings.ca } }),
      ...{ connectTimeout: 10_000, requestTimeout: patience },
    },
  });
  connection.on("error", () => undefined);
  await new Promise<void>((done, fail) => connection.connect((error) => (error ? fail(error) : done())));
  return {
    close: async () => connection.close(),
    run: (text, most) =>
      new Promise((done, fail) => {
        const tables: Table[] = [];
        let changed = 0;
        const request = new Request(text, (error, count) => {
          if (error) return fail(error);
          if (!tables.length) tables.push({ columns: [], rows: [], changed: count ?? changed, more: false });
          done(tables);
        });
        request.on("columnMetadata", (columns) =>
          tables.push({
            columns: (columns as unknown as Column[]).map(({ colName }) => colName),
            ...{ rows: [], changed: null, more: false },
          }),
        );
        request.on("row", (row: { value: unknown }[]) => {
          const table = tables.at(-1)!;
          if (table.rows.length < most) table.rows.push(row.map(({ value }) => shown(value)));
          else table.more = true;
        });
        request.on("done", (count) => {
          changed += count ?? 0;
        });
        connection.execSqlBatch(request);
      }),
  };
};
