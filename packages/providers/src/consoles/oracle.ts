import { type Opens, patience, shown } from "./console";

type Answer = { rows?: unknown[][]; metaData?: { name: string }[]; rowsAffected?: number };
/** What is used of the driver, which comes without types. */
type Driver = {
  OUT_FORMAT_ARRAY: number;
  getConnection(options: object): Promise<{
    callTimeout: number;
    execute(text: string, values: [], options: object): Promise<Answer>;
    close(): Promise<void>;
  }>;
};
export const oracleConsole: Opens<"oracledb"> = async (settings, { username, password }, { reach }) => {
  const { default: driver } = (await import("oracledb")) as unknown as { default: Driver };
  const { host, port, service, tls } = settings;
  const at = await reach(host, port);
  const encrypted = tls !== "off";
  // The driver compares the certificate with the address it was given, and a door of a gateway has another one.
  const door = at.host === "127.0.0.1" && host !== at.host;
  const connection = await driver.getConnection({
    ...{ user: username, password },
    connectString: `${encrypted ? "tcps" : "tcp"}://${encrypted && !door ? host : at.host}:${at.port}/${service}?connect_timeout=10`,
    ...(encrypted && door && { sslServerCertDN: `CN=${host}` }),
    ...(tls === "trust" && { sslServerDNMatch: false }),
  });
  connection.callTimeout = patience;
  return {
    close: () => connection.close(),
    async run(text, most) {
      // It takes one statement, without the sign that ends it. A block of code ends with one of its own.
      const block = /^\s*(declare|begin|create\s+(or\s+replace\s+)?(function|procedure|package|trigger|type))\b/i;
      const one = block.test(text) ? text : text.replace(/;\s*$/, "");
      const answer = await connection.execute(one, [], {
        ...{ outFormat: driver.OUT_FORMAT_ARRAY, maxRows: most + 1, autoCommit: true },
      });
      const { rows = [], metaData = [], rowsAffected } = answer;
      return [
        {
          columns: metaData.map(({ name }) => name),
          rows: rows.slice(0, most).map((row) => row.map(shown)),
          ...{ changed: rowsAffected ?? null, more: rows.length > most },
        },
      ];
    },
  };
};
