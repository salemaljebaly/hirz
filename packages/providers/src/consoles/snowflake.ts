import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { type Fetch, ProviderError, rest } from "../http";
import type { Opens } from "./console";

/** Who one is, signed with the private key, as its SQL API wants it. The names are in capitals there. */
function proof(account: string, user: string, pem: string) {
  const key = createPrivateKey(pem);
  const known = createPublicKey(key).export({ type: "spki", format: "der" });
  const who = `${account.replaceAll(".", "-")}.${user}`.toUpperCase();
  const now = Math.floor(Date.now() / 1000);
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${part({ alg: "RS256", typ: "JWT" })}.${part({
    iss: `${who}.SHA256:${createHash("sha256").update(known).digest("base64")}`,
    ...{ sub: who, iat: now, exp: now + 3000 },
  })}`;
  return `${body}.${sign("sha256", Buffer.from(body), key).toString("base64url")}`;
}

type Answer = {
  data?: (string | null)[][];
  resultSetMetaData?: { numRows: number; rowType: { name: string }[] };
  stats?: { numRowsInserted?: number; numRowsUpdated?: number; numRowsDeleted?: number };
};
/** It knows no connection that stays open, so what a statement sets is over when it is. */
export const snowflakeConsole: Opens<"snowflake"> = async (settings, { username, password: key }, { send }) => {
  const { account, warehouse, database, role } = settings;
  const host = account.toLowerCase().replaceAll("_", "-");
  const ask = (text: string, most: number) => {
    const headers = {
      authorization: `Bearer ${proof(account, username, key)}`,
      "x-snowflake-authorization-token-type": "KEYPAIR_JWT",
    };
    const api = rest("Snowflake", `https://${host}.snowflakecomputing.com/api/v2`, headers, send as Fetch);
    return api<Answer>("POST", "/statements", {
      ...{ statement: text.replace(/;\s*$/, ""), timeout: 45 },
      ...{ warehouse, database, role },
      parameters: { rows_per_resultset: String(most + 1) },
    });
  };
  await ask("select 1", 1);
  return {
    close: async () => undefined,
    async run(text, most) {
      const { data = [], resultSetMetaData: about, stats } = await ask(text, most);
      if (!about) throw new ProviderError("Snowflake", 0, "no_answer", "It took longer than 45 seconds.");
      const changed = stats && [stats.numRowsInserted, stats.numRowsUpdated, stats.numRowsDeleted];
      return [
        {
          columns: about.rowType.map(({ name }) => name),
          rows: data.slice(0, most),
          changed: changed ? changed.reduce<number>((sum, count) => sum + (count ?? 0), 0) : null,
          more: data.length > most,
        },
      ];
    },
  };
};
