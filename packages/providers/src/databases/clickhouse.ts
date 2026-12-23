import type { ConnectionSettings } from "@hirz/contracts";
import { issuing, rotating } from "../credentials";
import { type Fetch, slashless, soon, trusting } from "../http";
import { column, inQuotes, plainly, quoted, sqlIssuer, sqlService } from "./sql";

export function clickhouseConnection(settings: ConnectionSettings<"clickhouse">, send: Fetch) {
  const { user, password } = settings;
  const call = trusting(send, settings.ca);
  const url = slashless(settings.url);
  const service = sqlService(
    "ClickHouse",
    { user, password, database: "default" },
    async (login) => ({
      async run(statement) {
        const response = await call(`${url}/?default_format=JSONEachRow`, {
          method: "POST",
          body: statement,
          headers: { "x-clickhouse-user": login.user, "x-clickhouse-key": login.password },
          signal: soon(30),
        });
        const text = await response.text();
        if (!response.ok) {
          const code = response.headers.get("x-clickhouse-exception-code") ?? String(response.status);
          throw Object.assign(new Error(text.replace(/^Code: \d+\. DB::Exception: /, "")), { code });
        }
        return text
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line));
      },
      close: async () => undefined,
    }),
    // Unknown user, wrong password, and what it says for both when it wants to tell nothing.
    (code) => ["192", "193", "194", "516"].includes(code),
    "select currentUser() as me",
  );
  return Object.assign(service, { url });
}
type ClickHouse = ReturnType<typeof clickhouseConnection>;

const until = (date: Date) => `'${date.toISOString().slice(0, 19).replace("T", " ")} UTC'`;
export const clickhouseDynamic = issuing<ClickHouse, "clickhouse">("clickhouse", {
  issuer: (service, settings) =>
    sqlIssuer(service, settings, {
      make: (grant) => [
        `create user ${grant.name} identified with sha256_password by '${grant.password}' valid until ${until(grant.until)} default database ${inQuotes(plainly(settings.database))}`,
        `grant ${settings.rights === "read" ? "select" : "select, insert, alter update, alter delete"} on ${inQuotes(plainly(settings.database))}.* to ${grant.name}`,
      ],
      renew: (name, date) => [`alter user ${name} valid until ${until(date)}`],
      remove: (name) => [`drop user if exists ${name}`],
      fields: ({ name, password }) => ({ url: service.url, username: name, password, database: settings.database }),
    }),
  choices: {
    database: (service) =>
      column(
        service,
        "select name from system.databases where lower(name) not in ('system','information_schema') order by 1",
      ),
  },
});
export const clickhouseRotation = rotating<ClickHouse, "clickhouse-credentials">("clickhouse-credentials", {
  rotor: ({ as }) => ({
    how: "turns",
    set: (account, password) =>
      as({}, (sql) =>
        sql.run(`alter user ${inQuotes(plainly(account))} identified with sha256_password by '${password}'`),
      ),
    check: (user, password) => as({ user, password }, (sql) => sql.run("select 1")),
    fields: (username, password) => ({ username, password }),
  }),
  choices: {
    accounts: (service) =>
      column(
        service,
        `select name from system.users where storage = 'local_directory' and name <> currentUser() and name not like ${quoted("hirz\\_%")} order by 1`,
      ),
  },
});
