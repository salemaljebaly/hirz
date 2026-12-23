import { resolveSrv } from "node:dns/promises";
import type { ConnectionSettings } from "@hirz/contracts";
import type { Document, MongoClient } from "mongodb";
import { issuing, rotating } from "../credentials";
import type { Fetch } from "../http";
import { named, type Service } from "../sync";
import { fromDriver, type Reach, tlsOf, withPort } from "./sql";

const title = "MongoDB";
type Login = { user: string; password: string; database: string };
type Run = (database: string, command: Document) => Promise<Document>;
export function mongoConnection(settings: ConnectionSettings<"mongodb">, _send: Fetch, reach: Reach) {
  const own = { user: settings.user, password: settings.password, database: settings.authDatabase };
  const encryption = settings.srv && settings.tls === "off" ? { ...settings, tls: "verify" as const } : settings;
  const servers = async () => {
    if (!settings.srv) return settings.hosts.map((host) => withPort(host, 27017));
    const found = await resolveSrv(`_mongodb._tcp.${withPort(settings.hosts[0]!, 0).host}`);
    return found.map(({ name, port }) => ({ host: name, port }));
  };
  /**
   * One member after the other, until one takes changes. Letting the driver
   * look for them would lead to addresses that nobody checked.
   */
  const as = async <T>(login: Partial<Login>, work: (run: Run) => Promise<T>): Promise<T> => {
    const { user, password, database } = { ...own, ...login };
    const { MongoClient } = await import("mongodb");
    let last: unknown = new Error("None of its members takes changes.");
    try {
      for (const { host, port } of await servers()) {
        let client: MongoClient | undefined;
        try {
          const at = await reach(host, port);
          const tls = tlsOf(encryption, host);
          client = new MongoClient(`mongodb://${at.host}:${at.port}`, {
            auth: { username: user, password },
            authSource: database,
            directConnection: true,
            maxPoolSize: 1,
            appName: "hirz",
            serverSelectionTimeoutMS: 10_000,
            connectTimeoutMS: 10_000,
            socketTimeoutMS: 30_000,
            ...(tls && {
              tls: true,
              ...tls,
              ...(settings.tls === "trust" && { checkServerIdentity: () => undefined }),
            }),
          });
          await client.connect();
          const { isWritablePrimary } = await client.db("admin").command({ hello: 1 });
          if (!isWritablePrimary) continue;
        } catch (error) {
          last = error;
          await client?.close().catch(() => undefined);
          if ((error as { code?: number }).code === 18) throw error;
          continue;
        }
        const on = client;
        try {
          return await work((name, command) => on.db(name).command(command));
        } finally {
          await on.close().catch(() => undefined);
        }
      }
      throw last;
    } catch (error) {
      throw fromDriver(title, error, (code) => code === "18", [password, own.password]);
    }
  };
  const service: Service = {
    check: () =>
      as({}, async (run) => {
        const { authInfo } = await run("admin", { connectionStatus: 1 });
        return authInfo?.authenticatedUsers?.[0]?.user ?? own.user;
      }),
  };
  /** The address that an application uses, with all of the members. */
  const url = (user: string, password: string, database: string) => {
    const options = new URLSearchParams({
      authSource: own.database,
      ...(!settings.srv && settings.tls !== "off" && { tls: "true" }),
    });
    const login = `${encodeURIComponent(user)}:${encodeURIComponent(password)}`;
    return `mongodb${settings.srv ? "+srv" : ""}://${login}@${settings.hosts.join(",")}/${database}?${options}`;
  };
  return Object.assign(service, { as, url, users: own.database });
}
type Mongo = ReturnType<typeof mongoConnection>;

/** `read@shop` is the role `read` in the database `shop`. */
export const mongoRole = (text: string, usual: string) => {
  const at = text.lastIndexOf("@");
  return at < 0 ? { role: text, db: usual } : { role: text.slice(0, at), db: text.slice(at + 1) };
};
export const mongoRoles = (settings: { rights: string; roles: string[]; database: string }) =>
  settings.rights === "own"
    ? settings.roles.map((role) => mongoRole(role, settings.database))
    : [{ role: settings.rights === "read" ? "read" : "readWrite", db: settings.database }];
const databases = async ({ as }: Mongo) => {
  const { databases = [] } = await as({}, (run) => run("admin", { listDatabases: 1, nameOnly: true }));
  return named(
    databases.map(({ name }: { name: string }) => name).filter((name: string) => !/^(admin|local|config)$/.test(name)),
  );
};
export const mongoDynamic = issuing<Mongo, "mongo-db">("mongo-db", {
  issuer: ({ as, url, users }, settings) => ({
    async issue({ name, password }) {
      await as({}, (run) => run(users, { createUser: name, pwd: password, roles: mongoRoles(settings) }));
      const { database } = settings;
      return { fields: { url: url(name, password, database), username: name, password, database } };
    },
    remove: ({ name }) =>
      as({}, async (run) => {
        await run(users, { dropUser: name }).catch((error) => {
          // It is not there.
          if (error.code !== 11) throw error;
        });
      }),
  }),
  choices: { database: databases },
});
export const mongoRotation = rotating<Mongo, "mongodb-credentials">("mongodb-credentials", {
  rotor: ({ as }, { database }) => ({
    how: "turns",
    set: (account, password) => as({}, (run) => run(database, { updateUser: account, pwd: password })),
    check: (user, password) => as({ user, password, database }, (run) => run(database, { ping: 1 })),
    fields: (username, password) => ({ username, password }),
  }),
  choices: {
    accounts: ({ as }, { database = "admin" }) =>
      as({}, async (run) => {
        const { users } = await run(database, { usersInfo: 1 });
        return named(
          users.map(({ user }: { user: string }) => user).filter((user: string) => !user.startsWith("hirz_")),
        );
      }),
  },
});
