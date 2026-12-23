import type { ConnectionSettings } from "@hirz/contracts";
import { issuing, rotating } from "../credentials";
import type { Fetch } from "../http";
import { column, inQuotes, quoted, type Reach, type Row, sqlIssuer, sqlService } from "./sql";

export function oracleConnection(settings: ConnectionSettings<"oracle">, _send: Fetch, reach: Reach) {
  const { host, port, service: name, user, password } = settings;
  const service = sqlService(
    "Oracle",
    { user, password, database: name },
    async (login) => {
      const { default: driver } = await import("oracledb");
      const at = await reach(host, port);
      const encrypted = settings.tls === "verify";
      // The driver compares the certificate with the address it was given, and a door of a gateway has another one.
      const door = at.host === "127.0.0.1" && host !== at.host;
      const connection = await driver.getConnection({
        user: login.user,
        password: login.password,
        connectString: `${encrypted ? "tcps" : "tcp"}://${encrypted && !door ? host : at.host}:${at.port}/${name}?connect_timeout=10`,
        ...(encrypted && door && { sslServerCertDN: `CN=${host}` }),
        ...(settings.ca && { walletContent: settings.ca }),
      });
      connection.callTimeout = 30_000;
      return {
        run: async (text) =>
          ((await connection.execute(text, [], { outFormat: driver.OUT_FORMAT_OBJECT, autoCommit: true })).rows ??
            []) as Row[],
        close: () => connection.close(),
      };
    },
    (code) => /ORA-(01017|28000|01005)/.test(code),
    "select user from dual",
  );
  return Object.assign(service, { at: { host, port, name } });
}
type Oracle = ReturnType<typeof oracleConnection>;

export const oracleDynamic = issuing<Oracle, "oracle">("oracle", {
  naming: { upper: true, length: 28, password: 28 },
  issuer(service, settings) {
    const { at } = service;
    const owner = quoted(settings.schema.toUpperCase());
    const rights = settings.rights === "read" ? "select" : "select, insert, update, delete";
    return sqlIssuer(service, settings, {
      make: (grant) => [
        `create user ${grant.name} identified by "${grant.password}"`,
        `grant create session to ${grant.name}`,
        `begin
          for one in (select owner, table_name as thing, 'table' as what from all_tables where owner = ${owner} and nested = 'NO' and secondary = 'N'
            union all select owner, view_name, 'view' from all_views where owner = ${owner}) loop
            execute immediate 'grant ' || case one.what when 'view' then 'select' else '${rights}' end
              || ' on "' || one.owner || '"."' || one.thing || '" to ${grant.name}';
          end loop;
        end;`,
      ],
      // Whoever is still connected keeps the user from being dropped.
      remove: (user) => [
        `declare there number; begin
          select count(*) into there from all_users where username = '${user}';
          if there > 0 then
            execute immediate 'alter user ${user} account lock';
            begin
              execute immediate q'[begin for one in (select sid, serial# as no from v$session where username = '${user}') loop
                execute immediate 'alter system disconnect session ''' || one.sid || ',' || one.no || ''' immediate'; end loop; end;]';
            exception when others then null; end;
            execute immediate 'drop user ${user} cascade';
          end if;
        end;`,
      ],
      fields: ({ name, password }) => ({
        url: `${name}/${password}@${at.host}:${at.port}/${at.name}`,
        username: name,
        password,
        host: at.host,
        port: String(at.port),
        service: at.name,
      }),
    });
  },
  choices: {
    schema: (service) => column(service, "select username from all_users where oracle_maintained = 'N' order by 1"),
  },
});
export const oracleRotation = rotating<Oracle, "oracledb-credentials">("oracledb-credentials", {
  password: { length: 28 },
  rotor: ({ as }) => ({
    how: "turns",
    set: (account, password) =>
      as({}, (sql) =>
        sql.run(`alter user ${inQuotes(account.toUpperCase())} identified by "${password}" account unlock`),
      ),
    check: (user, password) => as({ user, password }, (sql) => sql.run("select 1 from dual")),
    fields: (username, password) => ({ username, password }),
  }),
  choices: {
    accounts: (service) => column(service, "select username from all_users where oracle_maintained = 'N' order by 1"),
  },
});
