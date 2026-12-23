import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, ProviderError, rest } from "../http";
import { named, oneByOne, syncing } from "../sync";

const name = (text: string) => `"${text.replaceAll('"', '""')}"`;
const quoted = (text: string) => `'${text.replaceAll("\\", "\\\\").replaceAll("'", "''")}'`;
export function snowflakeConnection({ account, token, role }: ConnectionSettings<"snowflake">, send: Fetch) {
  const host = account.toLowerCase().replaceAll("_", "-");
  const headers = { ...bearer(token), "x-snowflake-authorization-token-type": "PROGRAMMATIC_ACCESS_TOKEN" };
  const api = rest("Snowflake", `https://${host}.snowflakecomputing.com/api/v2`, headers, send);
  type Answer = { data: string[][]; resultSetMetaData: { rowType: { name: string }[]; partitionInfo?: object[] } };
  /** The rows of one statement, by the names of their columns. */
  const run = async (statement: string) => {
    const answer = await api<Answer>("POST", "/statements", { statement, timeout: 30, ...(role && { role }) });
    if (!answer.resultSetMetaData)
      throw new ProviderError("Snowflake", 0, "no_answer", "Snowflake did not finish in time.");
    if ((answer.resultSetMetaData.partitionInfo?.length ?? 1) > 1)
      throw new ProviderError("Snowflake", 400, "too_many", "There are too many secrets in this schema.");
    const columns = answer.resultSetMetaData.rowType.map((column) => column.name.toLowerCase());
    return answer.data.map((row) => Object.fromEntries(row.map((cell, i) => [columns[i]!, cell])));
  };
  return { run, account, check: async () => (await run("SELECT CURRENT_USER() AS ME"))[0]!.me! };
}
type Snowflake = ReturnType<typeof snowflakeConnection>;

export const snowflakeSync = syncing<Snowflake, "snowflake">("snowflake", {
  place({ run }, { database, schema }) {
    const at = `${name(database)}.${name(schema)}`;
    return {
      read: async () =>
        (await run(`SHOW SECRETS IN SCHEMA ${at}`)).map((row) => ({
          key: row.name!,
          fixed: row.secret_type !== "GENERIC_STRING",
        })),
      apply: oneByOne({
        // Replacing a secret would take away who may use it.
        write: (key, value, was) =>
          run(
            was
              ? `ALTER SECRET ${at}.${name(key)} SET SECRET_STRING = ${quoted(value)}`
              : `CREATE SECRET ${at}.${name(key)} TYPE = GENERIC_STRING SECRET_STRING = ${quoted(value)}`,
          ),
        remove: ({ key }) => run(`DROP SECRET IF EXISTS ${at}.${name(key)}`),
      }),
    };
  },
  choices: {
    database: async ({ run }) => named((await run("SHOW DATABASES")).map((row) => row.name)),
    schema: async ({ run }, { database = "" }) =>
      named((await run(`SHOW SCHEMAS IN DATABASE ${name(database)}`)).map((row) => row.name)),
  },
});
