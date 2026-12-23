import { slashless, trusting } from "../http";
import { type Opens, patience, shown } from "./console";

export const clickhouseConsole: Opens<"clickhouse"> = async (settings, { username, password }, { send }) => {
  const { host, port, tls, ca, database } = settings;
  const call = trusting(send, ca);
  const url = slashless(`${tls === "off" ? "http" : "https"}://${host.includes(":") ? `[${host}]` : host}:${port}`);
  // It forgets a session after a while, and one that is unknown is begun again.
  const query = new URLSearchParams({ database, session_id: crypto.randomUUID(), session_timeout: "3600" });
  const ask = async (text: string, most: number) => {
    query.set("max_result_rows", String(most + 1));
    query.set("result_overflow_mode", "break");
    query.set("default_format", "JSONCompact");
    const response = await call(`${url}/?${query}`, {
      method: "POST",
      body: text,
      headers: { "x-clickhouse-user": username, "x-clickhouse-key": password },
      signal: AbortSignal.timeout(patience),
    });
    const said = await response.text();
    if (response.ok) return said;
    const code = response.headers.get("x-clickhouse-exception-code") ?? String(response.status);
    throw Object.assign(new Error(said.replace(/^Code: \d+\. DB::Exception: /, "")), { code });
  };
  await ask("select 1", 1);
  return {
    close: async () => undefined,
    async run(text, most) {
      const said = await ask(text.replace(/;\s*$/, ""), most);
      if (!said.startsWith("{"))
        return [{ columns: said ? ["answer"] : [], rows: said ? [[said]] : [], changed: null, more: false }];
      const { meta, data } = JSON.parse(said) as { meta: { name: string }[]; data: unknown[][] };
      return [
        {
          columns: meta.map(({ name }) => name),
          rows: data.slice(0, most).map((row) => row.map(shown)),
          ...{ changed: null, more: data.length > most },
        },
      ];
    },
  };
};
