import { SQL } from "bun";
import { tlsOf } from "../databases/sql";
import { type Opens, patience, shown, type Table } from "./console";

type Answer = unknown[][] & { columns?: { name: string }[]; affectedRows?: number };
export const mysqlConsole: Opens<"mysql"> = async (settings, { username, password }, { reach }) => {
  const { host, port } = settings;
  const at = await reach(host, port);
  const tls = tlsOf(settings, host);
  const client = new SQL({
    adapter: "mysql",
    ...{ hostname: at.host, port: at.port, username, password },
    // Everybody may open this one. Without a name the driver would open `mysql`.
    database: settings.database ?? "information_schema",
    ...{ max: 1, connectionTimeout: 10, idleTimeout: 0 },
    ...(tls ? { tls } : { allowPublicKeyRetrieval: true }),
  } as never);
  const close = () => client.close({ timeout: 0 });
  let limit = 0;
  const ask = (text: string) => client.unsafe(text).values() as Promise<Answer | Answer[]>;
  try {
    await ask("select 1");
  } catch (error) {
    await close();
    throw error;
  }
  const table = (answer: Answer, most: number): Table => {
    const columns = (answer.columns ?? []).map(({ name }) => name);
    return {
      columns,
      rows: answer.slice(0, most).map((row) => row.map(shown)),
      changed: columns.length ? null : (answer.affectedRows ?? null),
      more: answer.length > most,
    };
  };
  return {
    close,
    async run(text, most) {
      // The driver keeps all rows of an answer, so the database has to stop.
      if (limit !== most) await ask(`set session sql_select_limit = ${most + 1}, max_execution_time = ${patience}`);
      limit = most;
      const answer = await ask(text);
      const several = !("columns" in answer) && Array.isArray(answer[0]) && "affectedRows" in answer[0];
      return several ? (answer as Answer[]).map((one) => table(one, most)) : [table(answer as Answer, most)];
    },
  };
};
