import type { Document } from "mongodb";
import { tlsOf } from "../databases/sql";
import { type Opens, patience, tableOf } from "./console";

/** `{"find": "orders", "filter": {…}}`: a command of MongoDB, as its documentation writes them. */
export const mongoConsole: Opens<"mongodb"> = async (settings, { username, password }, { reach }) => {
  const { MongoClient, BSON } = await import("mongodb");
  const { host, port, database, signsInAt } = settings;
  const at = await reach(host, port);
  const tls = tlsOf(settings, host);
  const client = new MongoClient(`mongodb://${at.host}:${at.port}`, {
    auth: { username, password },
    ...{ authSource: signsInAt, directConnection: true, maxPoolSize: 1, appName: "hirz" },
    ...{ serverSelectionTimeoutMS: 10_000, connectTimeoutMS: 10_000, socketTimeoutMS: patience },
    ...(tls && { tls: true, ...tls, ...(settings.tls === "trust" && { checkServerIdentity: () => undefined }) }),
  });
  await client.connect();
  const { EJSON } = BSON;
  const plain = (value: Document) => EJSON.serialize(value) as Record<string, unknown>;
  return {
    close: () => client.close(),
    async run(text, most) {
      let command: Document;
      try {
        command = EJSON.parse(text) as Document;
      } catch {
        throw new Error('Write a command as JSON, such as {"find": "orders", "limit": 10}.');
      }
      const { $db, ...rest } = command;
      const answer = await client.db(typeof $db === "string" ? $db : database).command(rest);
      const found = answer.cursor as { firstBatch: Document[]; id: { toString(): string } } | undefined;
      if (!found) return [tableOf([plain(answer)], most, typeof answer.n === "number" ? answer.n : null)];
      const table = tableOf(found.firstBatch.map(plain), most);
      return [{ ...table, more: table.more || found.id.toString() !== "0" }];
    },
  };
};
