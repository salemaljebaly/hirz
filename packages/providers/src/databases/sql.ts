import type { Grant, Held, Issuer } from "../credentials";
import { ProviderError } from "../http";
import { named, type Service } from "../sync";

export type Row = Record<string, unknown>;
export type Login = { user: string; password: string; database: string };
export type Sql = { run(statement: string): Promise<Row[]>; close(): Promise<unknown> };
/** A database that takes statements. Each piece of work gets a connection of its own and gives it back. */
export type SqlService = Service & {
  as<T>(login: Partial<Login>, work: (sql: Sql) => Promise<T>): Promise<T>;
};

/** Where a driver has to connect so that this host is reached: the address that was checked, or a door of a gateway. */
export type Reach = (host: string, port: number) => Promise<{ host: string; port: number }>;
export type Encryption = { tls: "verify" | "trust" | "off"; ca?: string | undefined };
/** The certificate has to be for the name that a person typed, whatever the address is. */
export const tlsOf = ({ tls, ca }: Encryption, host: string) =>
  tls === "off"
    ? undefined
    : {
        rejectUnauthorized: tls === "verify",
        ...(ca && { ca }),
        ...(!/^[\d.]+$|:/.test(host) && { servername: host }),
      };
export const withPort = (text: string, usual: number) => {
  const [, host = text, port] = /^(.*?)(?::(\d+))?$/.exec(text) ?? [];
  return { host, port: Number(port ?? usual) };
};

const away =
  /ECONN|ETIMEDOUT|EHOSTUNREACH|ENOTFOUND|EAI_AGAIN|ENETUNREACH|CONNECTION_REFUSED|ConnectionRefused|NJS-5\d\d|FailedToOpenSocket|ESOCKET|TIMEOUT|certificate|CERT|self.signed/i;
/** What a driver threw, in our words. What the database said helps whoever wrote the statement, so it goes on without the password. */
export function fromDriver(
  title: string,
  error: unknown,
  denied: (code: string, message: string) => boolean,
  hide: string[] = [],
): ProviderError {
  if (error instanceof ProviderError) return error;
  // SQL Server says several things at once. The first one is why.
  if (error instanceof AggregateError && error.errors.length) return fromDriver(title, error.errors[0], denied, hide);
  const { name = "" } = error as Error;
  // A refusal of our own, such as an address inside a private network.
  if (name === "Refusal") throw error;
  const known = error as { code?: unknown; errno?: unknown; message?: string; cause?: { code?: unknown } };
  const code = String(known.code ?? known.errno ?? known.cause?.code ?? name);
  let message = String(known.message ?? "").split("\n")[0]!;
  for (const secret of hide) if (secret) message = message.replaceAll(secret, "•••");
  if (denied(code, message))
    return new ProviderError(title, 401, code, `${title} does not accept the user or the password.`);
  if (away.test(`${code} ${name}`) || (away.test(message) && !/syntax/i.test(message))) {
    const why = /cert|self.signed/i.test(`${code} ${message}`) ? " Its certificate cannot be checked." : "";
    return new ProviderError(title, 0, why ? "certificate" : "unreachable", `${title} cannot be reached.${why}`);
  }
  return new ProviderError(title, 400, code.slice(0, 100), `${title} refused: ${message.slice(0, 300)}`);
}
/** Opens, works, closes, and turns every failure into one of ours. */
export function sqlService(
  title: string,
  own: Login,
  open: (login: Login) => Promise<Sql>,
  denied: (code: string, message: string) => boolean,
  ask: string,
): SqlService {
  const as: SqlService["as"] = async (login, work) => {
    const full = { ...own, ...login };
    let sql: Sql | undefined;
    try {
      sql = await open(full);
      return await work(sql);
    } catch (error) {
      throw fromDriver(title, error, denied, [own.password, full.password]);
    } finally {
      await sql?.close().catch(() => undefined);
    }
  };
  return {
    as,
    check: () => as({}, async (sql) => String(Object.values((await sql.run(ask))[0] ?? {})[0] ?? own.user)),
  };
}

const parts = (text: string) =>
  text
    .split(/;[ \t]*(?:\n|$)/)
    .map((statement) => statement.trim())
    .filter(Boolean);
const fill = (text: string, values: Record<string, string>) =>
  text.replace(/\{\{\s*(\w+)\s*\}\}/g, (all, name: string) => values[name] ?? all);
/** As every database reads it: `2027-01-31 12:00:00+00`. */
export const moment = (date: Date) => `${date.toISOString().slice(0, 19).replace("T", " ")}+00`;

export type Dialect = {
  database?: string | undefined;
  make(grant: Grant): string[];
  remove(name: string): string[];
  renew?(name: string, until: Date): string[];
  fields(grant: Grant): Record<string, string>;
};
type Own = { rights?: string; create?: string | undefined; remove?: string | undefined };
/** A user that is made with statements: ours, or those that somebody wrote. */
export function sqlIssuer(service: SqlService, settings: Own, dialect: Dialect): Issuer {
  const at = dialect.database ? { database: dialect.database } : {};
  const run = (statements: string[], hide: string[] = []) =>
    service.as(at, async (sql) => {
      for (const statement of statements)
        try {
          await sql.run(statement);
        } catch (error) {
          const said = error as Error;
          for (const secret of hide) said.message = said.message.replaceAll(secret, "•••");
          throw said;
        }
    });
  const values = ({ name, password, until }: Grant) => ({
    name,
    password,
    until: moment(until),
    database: dialect.database ?? "",
  });
  const own = settings.create && (settings.rights === undefined || settings.rights === "own");
  return {
    async issue(grant) {
      const { password } = grant;
      await run(own ? parts(fill(settings.create!, values(grant))) : dialect.make(grant), [password]);
      return { fields: dialect.fields(grant) };
    },
    ...(dialect.renew && !own && { renew: ({ name }: Held, until: Date) => run(dialect.renew!(name, until)) }),
    remove: ({ name }) =>
      run(
        settings.remove
          ? parts(fill(settings.remove, { name, database: dialect.database ?? "" }))
          : dialect.remove(name),
      ),
  };
}
/** The first column of every row, to choose from. */
export const column = (service: SqlService, statement: string, login: Partial<Login> = {}) =>
  service.as(login, async (sql) => named((await sql.run(statement)).map((row) => String(Object.values(row)[0]))));
export const quoted = (text: string) => `'${text.replaceAll("'", "''")}'`;
export const inQuotes = (text: string) => `"${text.replaceAll('"', '""')}"`;
/** MySQL and ClickHouse read a backslash as the begin of something else, and then a quote after it would end nothing. */
export const plainly = (text: string) => text.replaceAll("\\", "\\\\");
/** `scheme://user:password@host:port/database`, with everything written the way addresses need it. */
export const address = (scheme: string, { name, password }: Grant, host: string, port: number, rest = "") =>
  `${scheme}://${encodeURIComponent(name)}:${encodeURIComponent(password)}@${host.includes(":") ? `[${host}]` : host}:${port}${rest}`;
