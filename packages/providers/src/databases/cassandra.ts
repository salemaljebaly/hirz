import type { ConnectionSettings } from "@hirz/contracts";
import { issuing } from "../credentials";
import type { Fetch } from "../http";
import { column, inQuotes, type Reach, type Row, sqlIssuer, sqlService, tlsOf, withPort } from "./sql";

export function cassandraConnection(settings: ConnectionSettings<"cassandra">, _send: Fetch, reach: Reach) {
  const { hosts, user, password, datacenter } = settings;
  const service = sqlService(
    "Cassandra",
    { user, password, database: "" },
    async (login) => {
      const { default: driver } = await import("cassandra-driver");
      const at = await Promise.all(hosts.map((one) => withPort(one, 9042)).map(({ host, port }) => reach(host, port)));
      const client = new driver.Client({
        contactPoints: at.map(({ host, port }) => `${host}:${port}`),
        localDataCenter: datacenter,
        authProvider: new driver.auth.PlainTextAuthProvider(login.user, login.password),
        ...(settings.tls !== "off" && { sslOptions: tlsOf(settings, withPort(hosts[0]!, 9042).host)! }),
        // One statement does not need a pool, and the other nodes may only be reachable from inside.
        policies: {
          loadBalancing: new driver.policies.loadBalancing.AllowListPolicy(
            new driver.policies.loadBalancing.DCAwareRoundRobinPolicy(datacenter),
            at.map(({ host, port }) => `${host}:${port}`),
          ),
        },
        pooling: { coreConnectionsPerHost: { 0: 1 }, warmup: false },
        socketOptions: { connectTimeout: 10_000, readTimeout: 30_000 },
      });
      try {
        await client.connect();
      } catch (error) {
        await client.shutdown().catch(() => undefined);
        const [first] = Object.values((error as { innerErrors?: object }).innerErrors ?? {});
        throw first ?? error;
      }
      return {
        run: async (text) => ((await client.execute(text)).rows ?? []) as unknown as Row[],
        close: () => client.shutdown(),
      };
    },
    (_, message) => /provided username .* incorrect|authentication/i.test(message),
    "select cluster_name from system.local",
  );
  return Object.assign(service, { hosts });
}
type Cassandra = ReturnType<typeof cassandraConnection>;

export const cassandraDynamic = issuing<Cassandra, "cassandra">("cassandra", {
  issuer(service, settings) {
    const all = `keyspace ${inQuotes(settings.keyspace)}`;
    return sqlIssuer(service, settings, {
      make: (grant) => [
        `create role ${grant.name} with password = '${grant.password}' and login = true`,
        `grant select on ${all} to ${grant.name}`,
        ...(settings.rights === "read" ? [] : [`grant modify on ${all} to ${grant.name}`]),
      ],
      remove: (name) => [`drop role if exists ${name}`],
      fields: ({ name, password }) => ({
        hosts: service.hosts.join(","),
        username: name,
        password,
        keyspace: settings.keyspace,
      }),
    });
  },
  choices: {
    keyspace: async (service) =>
      (await column(service, "select keyspace_name from system_schema.keyspaces")).filter(
        ({ value }) => !/^system/.test(value),
      ),
  },
});
