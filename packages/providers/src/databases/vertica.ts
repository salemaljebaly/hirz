import type { ConnectionSettings } from "@hirz/contracts";
import { issuing } from "../credentials";
import type { Fetch } from "../http";
import { address, inQuotes, type Reach, sqlIssuer, sqlService, tlsOf } from "./sql";

export function verticaConnection(settings: ConnectionSettings<"vertica">, _send: Fetch, reach: Reach) {
  const { host, port, user, password, database } = settings;
  const service = sqlService(
    "Vertica",
    { user, password, database },
    async (login) => {
      const { default: driver } = await import("vertica-nodejs");
      const tls = tlsOf(settings, host);
      const client = new driver.Client({
        ...(await reach(host, port)),
        ...login,
        ...(tls ? { tls_config: tls, tls_mode: "require" } : { tls_mode: "disable" }),
        connectionTimeoutMillis: 10_000,
      });
      client.on("error", () => undefined);
      await client.connect();
      return { run: async (text) => (await client.query(text)).rows ?? [], close: () => client.end() };
    },
    (code, message) => code === "28000" || /invalid username or password|authentication failed/i.test(message),
    "select current_user() as me",
  );
  return Object.assign(service, { at: { host, port, database } });
}
type Vertica = ReturnType<typeof verticaConnection>;

export const verticaDynamic = issuing<Vertica, "vertica">("vertica", {
  issuer(service, settings) {
    const { at } = service;
    const schema = inQuotes(settings.schema);
    return sqlIssuer(service, settings, {
      make: (grant) => [
        `create user ${grant.name} identified by '${grant.password}'`,
        `grant usage on schema ${schema} to ${grant.name}`,
        `grant ${settings.rights === "read" ? "select" : "select, insert, update, delete"} on all tables in schema ${schema} to ${grant.name}`,
      ],
      remove: (name) => [`select close_user_sessions('${name}')`, `drop user if exists ${name} cascade`],
      fields: (grant) => ({
        url: address("vertica", grant, at.host, at.port, `/${encodeURIComponent(at.database)}`),
        username: grant.name,
        password: grant.password,
        host: at.host,
        port: String(at.port),
        database: at.database,
      }),
    });
  },
});
