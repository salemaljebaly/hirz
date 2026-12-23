import type { ConnectionSettings } from "@hirz/contracts";
import { issuing } from "../credentials";
import type { Fetch } from "../http";
import { inQuotes, type Reach, type Row, sqlIssuer, sqlService, tlsOf } from "./sql";

type Client = {
  connect(done: (error: Error | null) => void): void;
  exec(statement: string, done: (error: Error | null, rows: unknown) => void): void;
  on(event: "error", listener: () => void): void;
  end(): void;
};
export function hanaConnection(settings: ConnectionSettings<"sap-hana">, _send: Fetch, reach: Reach) {
  const { host, port, user, password } = settings;
  const service = sqlService(
    "SAP HANA",
    { user, password, database: "" },
    async (login) => {
      const { default: driver } = await import("hdb");
      const client: Client = driver.createClient({
        ...(await reach(host, port)),
        user: login.user,
        password: login.password,
        initializationTimeout: 10_000,
        ...(settings.tls !== "off" && { useTLS: true, ...tlsOf(settings, host) }),
      });
      client.on("error", () => undefined);
      await new Promise<void>((done, fail) => client.connect((error) => (error ? fail(error) : done())));
      const run = (text: string) =>
        new Promise<Row[]>((done, fail) =>
          client.exec(text, (error, rows) => (error ? fail(error) : done(Array.isArray(rows) ? rows : []))),
        );
      return { run, close: async () => client.end() };
    },
    (code) => code === "10",
    "select current_user from dummy",
  );
  return Object.assign(service, { at: { host, port } });
}
type Hana = ReturnType<typeof hanaConnection>;

const at = (date: Date) => `'${date.toISOString().slice(0, 19).replace("T", " ")}'`;
export const hanaDynamic = issuing<Hana, "sap-hana">("sap-hana", {
  naming: { upper: true },
  issuer: (service, settings) =>
    sqlIssuer(service, settings, {
      make: (grant) => [
        `create user ${grant.name} password "${grant.password}" no force_first_password_change valid until ${at(grant.until)}`,
        `grant ${settings.rights === "read" ? "select" : "select, insert, update, delete, execute"} on schema ${inQuotes(settings.schema)} to ${grant.name}`,
      ],
      renew: (name, until) => [`alter user ${name} valid until ${at(until)}`],
      remove: (name) => [
        `do begin declare there int; select count(*) into there from users where user_name = '${name}';
          if :there > 0 then exec 'drop user ${name} cascade'; end if; end`,
      ],
      fields: ({ name, password }) => ({
        username: name,
        password,
        host: service.at.host,
        port: String(service.at.port),
        schema: settings.schema,
      }),
    }),
});
