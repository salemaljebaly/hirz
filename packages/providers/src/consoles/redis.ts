import { RedisClient } from "bun";
import { address, tlsOf } from "../databases/sql";
import { type Opens, shown } from "./console";

/** Words, with quotes around those that have spaces in them, as in redis-cli. */
export function wordsIn(text: string): string[] {
  const words: string[] = [];
  for (const [, quoted, single, bare] of text.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|([^\s"']+)/g))
    words.push(quoted === undefined ? (single ?? bare ?? "") : quoted.replace(/\\(.)/g, "$1"));
  return words;
}
export const redisConsole: Opens<"redis"> = async (settings, { username, password }, { reach }) => {
  const { host, port } = settings;
  const at = await reach(host, port);
  const tls = tlsOf(settings, host);
  const client = new RedisClient(
    address(tls ? "rediss" : "redis", { name: username, password, until: new Date() }, at.host, at.port),
    { connectionTimeout: 10_000, autoReconnect: false, maxRetries: 0, ...(tls && { tls: tls as never }) },
  );
  await client.connect();
  return {
    close: async () => client.close(),
    async run(text, most) {
      const tables = [];
      for (const line of text.split("\n").filter((line) => line.trim())) {
        const [name = "", ...rest] = wordsIn(line);
        const answer = await client.send(name, rest);
        const pairs = answer && typeof answer === "object" && !Array.isArray(answer) && Object.entries(answer);
        const rows = pairs
          ? pairs.map((pair: unknown[]) => pair.map(shown))
          : [answer].flat().map((one) => [shown(one)]);
        const columns = pairs ? ["key", "value"] : ["answer"];
        tables.push({ columns, rows: rows.slice(0, most), changed: null, more: rows.length > most });
      }
      return tables;
    },
  };
};
