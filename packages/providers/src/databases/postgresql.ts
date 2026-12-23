import type { ConnectionSettings } from "@hirz/contracts";
import { Client } from "pg";
import { issuing, rotating } from "../credentials";
import type { Fetch } from "../http";
import { address, column, inQuotes, moment, quoted, type Reach, sqlIssuer, sqlService, tlsOf } from "./sql";

const title = "PostgreSQL";
type Settings = ConnectionSettings<"postgresql">;
export function postgresConnection(settings: Settings, _send: Fetch, reach: Reach) {
  const { host, port, user, password, database } = settings;
  const service = sqlService(
    title,
    { user, password, database },
    async (login) => {
      const client = new Client({
        ...(await reach(host, port)),
        ...login,
        ssl: tlsOf(settings, host) ?? false,
        connectionTimeoutMillis: 10_000,
        query_timeout: 30_000,
        application_name: "hirz",
      });
      // Told once more through the query that was running, or through nothing when none was.
      client.on("error", () => undefined);
      await client.connect();
      return { run: async (text) => (await client.query(text)).rows ?? [], close: () => client.end() };
    },
    (code) => ["28P01", "28000"].includes(code),
    "select current_user",
  );
  return Object.assign(service, { at: { host, port, database, tls: settings.tls } });
}
export type Postgres = Pick<ReturnType<typeof postgresConnection>, "as" | "check" | "at">;

export type PostgresPlace = {
  database?: string | undefined;
  schema: string;
  rights: "read" | "write" | "own";
  create?: string | undefined;
  remove?: string | undefined;
};
export function postgresIssuer(service: Postgres, settings: PostgresPlace) {
  const { at } = service;
  const database = settings.database ?? at.database;
  const schema = inQuotes(settings.schema);
  const [tables, sequences] =
    settings.rights === "read" ? ["select", "select"] : ["select, insert, update, delete", "usage, select, update"];
  return sqlIssuer(service, settings, {
    database,
    make: ({ name, password, until }) => [
      `create role ${name} login password '${password}' valid until '${moment(until)}'`,
      `grant connect on database ${inQuotes(database)} to ${name}`,
      `grant usage on schema ${schema} to ${name}`,
      `grant ${tables} on all tables in schema ${schema} to ${name}`,
      `grant ${sequences} on all sequences in schema ${schema} to ${name}`,
    ],
    renew: (name, until) => [`alter role ${name} valid until '${moment(until)}'`],
    // What the user made in the meantime goes to us instead of being lost.
    remove: (name) => [
      `do $$ begin if exists (select from pg_roles where rolname = '${name}') then
        alter role ${name} nologin;
        perform pg_terminate_backend(pid) from pg_stat_activity where usename = '${name}';
        if not pg_has_role(current_user, '${name}', 'member') then grant ${name} to current_user; end if;
        reassign owned by ${name} to current_user;
        drop owned by ${name};
        drop role ${name};
      end if; end $$`,
    ],
    fields: (grant) => ({
      url: address(
        "postgresql",
        grant,
        at.host,
        at.port,
        `/${encodeURIComponent(database)}${at.tls === "off" ? "" : "?sslmode=require"}`,
      ),
      username: grant.name,
      password: grant.password,
      host: at.host,
      port: String(at.port),
      database,
    }),
  });
}
const schemas =
  "select nspname from pg_namespace where nspname !~ '^pg_' and nspname <> 'information_schema' order by 1";
export const postgresDynamic = issuing<Postgres, "postgresql">("postgresql", {
  issuer: postgresIssuer,
  choices: {
    database: (service) => column(service, "select datname from pg_database where not datistemplate order by 1"),
    schema: (service, { database }) => column(service, schemas, database ? { database } : {}),
  },
});
export const postgresRotation = rotating<Postgres, "postgres-credentials">("postgres-credentials", {
  rotor: ({ as }) => ({
    how: "turns",
    set: (account, password) =>
      as({}, (sql) => sql.run(`alter role ${inQuotes(account)} with password '${password}' valid until 'infinity'`)),
    check: (user, password) => as({ user, password }, (sql) => sql.run("select 1")),
    fields: (username, password) => ({ username, password }),
  }),
  choices: {
    accounts: (service) =>
      column(
        service,
        `select rolname from pg_roles where rolcanlogin and rolname <> current_user and rolname !~ ${quoted("^hirz_")} order by 1`,
      ),
  },
});
