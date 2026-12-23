import type { ConnectionSettings } from "@hirz/contracts";
import { SQL } from "bun";
import { issuing, rotating } from "../credentials";
import type { Fetch } from "../http";
import {
  address,
  column,
  plainly,
  quoted,
  type Reach,
  type Row,
  type SqlService,
  sqlIssuer,
  sqlService,
  tlsOf,
} from "./sql";

const name = (text: string) => `\`${text.replaceAll("`", "``")}\``;
export function mysqlConnection(settings: ConnectionSettings<"mysql">, _send: Fetch, reach: Reach) {
  const { host, port, user, password } = settings;
  const service = sqlService(
    "MySQL",
    // Everybody may open this one. Without a name the driver would open `mysql`.
    { user, password, database: "information_schema" },
    async ({ user: username, ...login }) => {
      const tls = tlsOf(settings, host);
      const at = await reach(host, port);
      const client = new SQL({
        adapter: "mysql",
        hostname: at.host,
        port: at.port,
        username,
        ...login,
        max: 1,
        connectionTimeout: 10,
        ...(tls ? { tls } : { allowPublicKeyRetrieval: true }),
      } as never);
      return { run: async (text) => (await client.unsafe(text)) as Row[], close: () => client.close({ timeout: 0 }) };
    },
    (_, message) => /access denied for user .*using password/i.test(message),
    "select current_user()",
  );
  return Object.assign(service, { at: { host, port } });
}
type Mysql = ReturnType<typeof mysqlConnection>;

/** `name@host` as MySQL shows it. Without a host it is everybody's `%`. */
const accountOf = (text: string) => {
  const at = text.lastIndexOf("@");
  const [user, host] = at < 0 ? [text, "%"] : [text.slice(0, at), text.slice(at + 1)];
  return `${quoted(plainly(user))}@${quoted(plainly(host))}`;
};
const endSessions = (service: SqlService, user: string) =>
  service.as({}, async (sql) => {
    for (const { id } of await sql.run(`select id from processlist where user = ${quoted(user)}`))
      await sql.run(`kill ${Number(id)}`).catch(() => undefined);
  });

export const mysqlDynamic = issuing<Mysql, "mysql">("mysql", {
  naming: { length: 32 },
  issuer(service, settings) {
    const { at } = service;
    const rights =
      settings.rights === "read" ? "select, show view" : "select, insert, update, delete, show view, execute";
    const issuer = sqlIssuer(service, settings, {
      make: (grant) => [
        `create user '${grant.name}'@'%' identified by '${grant.password}'`,
        `grant ${rights} on ${name(settings.database)}.* to '${grant.name}'@'%'`,
      ],
      remove: (user) => [`drop user if exists '${user}'@'%'`],
      fields: (grant) => ({
        url: address("mysql", grant, at.host, at.port, `/${encodeURIComponent(settings.database)}`),
        username: grant.name,
        password: grant.password,
        host: at.host,
        port: String(at.port),
        database: settings.database,
      }),
    });
    return {
      ...issuer,
      // A user that is gone may go on in a connection that is open.
      async remove(held) {
        await issuer.remove(held);
        await endSessions(service, held.name);
      },
    };
  },
  choices: {
    database: (service) =>
      column(
        service,
        "select schema_name from schemata where schema_name not in ('mysql','sys','information_schema','performance_schema') order by 1",
      ),
  },
});
export const mysqlRotation = rotating<Mysql, "mysql-credentials">("mysql-credentials", {
  rotor: ({ as }) => ({
    how: "turns",
    set: (account, password) =>
      as({}, (sql) => sql.run(`alter user ${accountOf(account)} identified by '${password}'`)),
    check: (account, password) => as({ user: account.replace(/@[^@]*$/, ""), password }, (sql) => sql.run("select 1")),
    fields: (account, password) => ({ username: account.replace(/@[^@]*$/, ""), password }),
  }),
});
