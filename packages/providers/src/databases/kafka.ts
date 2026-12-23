import { pbkdf2Sync, randomBytes } from "node:crypto";
import type { ConnectionSettings } from "@hirz/contracts";
import type { Acl, AclFilter, Connection } from "@platformatic/kafka";
import { issuing } from "../credentials";
import { type Fetch, ProviderError } from "../http";
import type { Service } from "../sync";
import { fromDriver, type Reach, tlsOf, withPort } from "./sql";

const title = "Kafka";
const sha512 = 2;
type Answer = { errorCode: number; errorMessage?: string | null };
export function kafkaConnection(settings: ConnectionSettings<"kafka">, _send: Fetch, reach: Reach) {
  const own = { user: settings.user, password: settings.password, mechanism: settings.mechanism };
  /** The first broker that answers. Each of them passes changes on to whoever has to know. */
  const as = async <T>(login: Partial<typeof own>, work: (connection: Connection) => Promise<T>): Promise<T> => {
    const { user, password, mechanism } = { ...own, ...login };
    const { Connection } = await import("@platformatic/kafka");
    let last: unknown;
    try {
      for (const broker of settings.brokers) {
        const { host, port } = withPort(broker, 9092);
        const at = await reach(host, port);
        const connection = new Connection("hirz", {
          connectTimeout: 10_000,
          requestTimeout: 30_000,
          sasl: { mechanism, username: user, password },
          ...(settings.tls !== "off" && { tls: tlsOf(settings, host)! }),
        });
        connection.on("error", () => undefined);
        try {
          await connection.connect(at.host, at.port);
        } catch (error) {
          last = error;
          if (/auth/i.test(`${(error as Error).name} ${(error as Error).message}`)) throw error;
          continue;
        }
        try {
          return await work(connection);
        } finally {
          await connection.close().catch(() => undefined);
        }
      }
      throw last;
    } catch (error) {
      // What the broker said is wrapped in what the driver says about it.
      const inner = (error as { errors?: Error[] }).errors?.[0] ?? (error as Error).cause ?? error;
      const denied = (code: string, message: string) =>
        /authenticat/i.test(`${code} ${message} ${(error as Error).message}`);
      throw fromDriver(title, inner, denied, [password, own.password]);
    }
  };
  const service: Service = {
    check: () => as({}, async () => own.user),
  };
  return Object.assign(service, { as, brokers: settings.brokers.join(",") });
}
type Kafka = ReturnType<typeof kafkaConnection>;

const fine = (answers: Answer[], also: number[] = []) => {
  const bad = answers.find(({ errorCode }) => errorCode && !also.includes(errorCode));
  if (!bad) return;
  const why = bad.errorMessage ?? `code ${bad.errorCode}`;
  const denied = [29, 31, 58].includes(bad.errorCode);
  throw new ProviderError(title, denied ? 403 : 400, String(bad.errorCode), `Kafka refused: ${why.slice(0, 300)}`);
};
const kinds = { topic: 2, group: 3, any: 1 } as const;
const patterns = { any: 1, literal: 3, prefixed: 4 } as const;
const operations = { any: 1, read: 3, write: 4, describe: 8 } as const;
/** A star at the end stands for everything that begins like this. */
const pattern = (kind: "topic" | "group", text: string) => {
  const prefix = text.endsWith("*") && text !== "*";
  return {
    resourceType: kinds[kind],
    resourceName: prefix ? text.slice(0, -1) : text,
    resourcePatternType: prefix ? patterns.prefixed : patterns.literal,
  };
};
const iterations = 8192;
export const kafkaDynamic = issuing<Kafka, "kafka">("kafka", {
  issuer: ({ as, brokers }, { topics, groups, rights }) => ({
    issue: ({ name, password }) =>
      as({}, async (connection) => {
        const { alterUserScramCredentialsV0, createAclsV3 } = await import("@platformatic/kafka/apis");
        const allow = (on: ReturnType<typeof pattern>, operation: number) =>
          ({ ...on, principal: `User:${name}`, host: "*", operation, permissionType: 3 }) as Acl;
        const [reads, writes] = [rights !== "write", rights !== "read"];
        // First what it may do. A user without rights can do nothing, rights without a user neither.
        const { results: made } = await createAclsV3.api.async(connection, [
          ...topics.flatMap((topic) => [
            allow(pattern("topic", topic), operations.describe),
            ...(reads ? [allow(pattern("topic", topic), operations.read)] : []),
            ...(writes ? [allow(pattern("topic", topic), operations.write)] : []),
          ]),
          ...(reads ? groups.map((group) => allow(pattern("group", group), operations.read)) : []),
        ]);
        fine(made);
        const salt = randomBytes(24);
        const saltedPassword = pbkdf2Sync(password, salt, iterations, 64, "sha512");
        const { results } = await alterUserScramCredentialsV0.api.async(
          connection,
          [],
          [{ name, mechanism: sha512, iterations, salt, saltedPassword }],
        );
        fine(results);
        return { fields: { brokers, username: name, password, mechanism: "SCRAM-SHA-512" } };
      }),
    remove: ({ name }) =>
      as({}, async (connection) => {
        const { alterUserScramCredentialsV0, deleteAclsV3 } = await import("@platformatic/kafka/apis");
        const deletions = [{ name, mechanism: sha512 }];
        const gone = await alterUserScramCredentialsV0.api.async(connection, deletions, []).catch((error) => {
          // It is not there.
          if (!/RESOURCE_NOT_FOUND|"?91\b/.test(`${error.message} ${JSON.stringify(error.errors ?? "")}`)) throw error;
        });
        if (gone) fine(gone.results, [91]);
        const all = {
          resourceType: kinds.any,
          resourceName: null,
          resourcePatternType: patterns.any,
          principal: `User:${name}`,
          host: null,
          operation: operations.any,
          permissionType: 1,
        } as AclFilter;
        const { filterResults } = await deleteAclsV3.api.async(connection, [all]);
        fine(filterResults);
      }),
  }),
});
