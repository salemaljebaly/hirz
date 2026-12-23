import type { ConnectionSettings } from "@hirz/contracts";
import { type Issuer, issuing, rotating } from "../credentials";
import type { Fetch } from "../http";
import { column, type Dialect, quoted, type Reach, type Row, sqlIssuer, sqlService } from "./sql";

const name = (text: string) => `[${text.replaceAll("]", "]]")}]`;
export function mssqlConnection(settings: ConnectionSettings<"mssql">, _send: Fetch, reach: Reach) {
  const { host, port, user, password, database } = settings;
  const service = sqlService(
    "SQL Server",
    { user, password, database },
    async (login) => {
      const { Connection, Request } = await import("tedious");
      const at = await reach(host, port);
      const connection = new Connection({
        server: at.host,
        authentication: { type: "default", options: { userName: login.user, password: login.password } },
        options: {
          port: at.port,
          database: login.database,
          encrypt: settings.tls !== "off",
          trustServerCertificate: settings.tls !== "verify",
          serverName: host,
          ...(settings.ca && { cryptoCredentialsDetails: { ca: settings.ca } }),
          connectTimeout: 10_000,
          requestTimeout: 30_000,
          rowCollectionOnRequestCompletion: true,
          useColumnNames: true,
          appName: "hirz",
        },
      });
      connection.on("error", () => undefined);
      await new Promise<void>((done, fail) => connection.connect((error) => (error ? fail(error) : done())));
      const run = (text: string) =>
        new Promise<Row[]>((done, fail) => {
          const request = new Request(text, (error, _count, rows) =>
            error
              ? fail(error)
              : done(
                  (rows as unknown as Record<string, { value: unknown }>[]).map((row) =>
                    Object.fromEntries(Object.entries(row).map(([key, cell]) => [key, cell.value])),
                  ),
                ),
          );
          connection.execSqlBatch(request);
        });
      return { run, close: async () => connection.close() };
    },
    (code, message) => code === "ELOGIN" || /login failed/i.test(message),
    "select suser_sname() as me",
  );
  return Object.assign(service, { at: { host, port, database } });
}
type Mssql = ReturnType<typeof mssqlConnection>;

const rightsOf = (rights: string) => (rights === "read" ? "select" : "select, insert, update, delete, execute");
const fieldsOf =
  ({ at }: Mssql, database: string): Dialect["fields"] =>
  ({ name: user, password }) => ({
    url: `Server=${at.host},${at.port};Database=${database};User Id=${user};Password=${password};Encrypt=True`,
    username: user,
    password,
    host: at.host,
    port: String(at.port),
    database,
  });
const endSessions = (user: string) => `declare @kill nvarchar(max) = N'';
  select @kill += N'kill ' + cast(session_id as nvarchar(10)) + N';' from sys.dm_exec_sessions where login_name = '${user}';
  begin try exec(@kill) end try begin catch end catch`;
const inDatabase = (service: Mssql, settings: { database?: string | undefined }) =>
  settings.database ?? service.at.database;

export const mssqlDynamic = issuing<Mssql, "mssql">("mssql", {
  issuer: (service, settings): Issuer =>
    sqlIssuer(service, settings, {
      database: settings.database,
      make: (grant) => [
        `create login ${grant.name} with password = '${grant.password}', default_database = ${name(settings.database)}`,
        `create user ${grant.name} for login ${grant.name}`,
        `grant ${rightsOf(settings.rights)} on schema::${name(settings.schema)} to ${grant.name}`,
      ],
      remove: (user) => [
        `if suser_id('${user}') is not null alter login ${user} disable`,
        endSessions(user),
        `drop user if exists ${user}`,
        `if suser_id('${user}') is not null drop login ${user}`,
      ],
      fields: fieldsOf(service, settings.database),
    }),
  choices: {
    database: (service) => column(service, "select name from sys.databases where database_id > 4 order by 1"),
  },
});
/** Azure has no logins that a database could be opened with from outside, so the user lives in the database itself. */
export const azureSqlDynamic = issuing<Mssql, "azure-sql-database">("azure-sql-database", {
  issuer: (service, settings) =>
    sqlIssuer(service, settings, {
      database: inDatabase(service, settings),
      make: (grant) => [
        `create user ${grant.name} with password = '${grant.password}'`,
        `grant ${rightsOf(settings.rights)} on schema::${name(settings.schema)} to ${grant.name}`,
      ],
      remove: (user) => [endSessions(user), `drop user if exists ${user}`],
      fields: fieldsOf(service, inDatabase(service, settings)),
    }),
});
export const mssqlRotation = rotating<Mssql, "mssql-credentials">("mssql-credentials", {
  rotor: ({ as }) => ({
    how: "turns",
    set: (account, password) => as({}, (sql) => sql.run(`alter login ${name(account)} with password = '${password}'`)),
    check: (user, password) => as({ user, password }, (sql) => sql.run("select 1 as one")),
    fields: (username, password) => ({ username, password }),
  }),
  choices: {
    accounts: (service) =>
      column(
        service,
        `select name from sys.sql_logins where is_disabled = 0 and name not like ${quoted("##%")} and name <> suser_sname() order by 1`,
      ),
  },
});
