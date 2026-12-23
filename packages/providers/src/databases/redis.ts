import type { ConnectionSettings } from "@hirz/contracts";
import { RedisClient } from "bun";
import { issuing, rotating } from "../credentials";
import type { Fetch } from "../http";
import { named, type Service } from "../sync";
import { address, fromDriver, type Reach, tlsOf } from "./sql";

const title = "Redis";
type Call = (...command: string[]) => Promise<unknown>;
type At = { host: string; port: number };
export function redisConnection(settings: ConnectionSettings<"redis">, _send: Fetch, reach: Reach) {
  const { host, port } = settings;
  const own = { user: settings.user, password: settings.password };
  const as = async <T>(login: Partial<typeof own>, work: (call: Call) => Promise<T>, to: At = { host, port }) => {
    const { user, password } = { ...own, ...login };
    const at = await reach(to.host, to.port);
    // Its certificate is for the name, also when another node is asked by its address.
    const tls = tlsOf(settings, host);
    const client = new RedisClient(
      address(tls ? "rediss" : "redis", { name: user, password, until: new Date() }, at.host, at.port),
      { connectionTimeout: 10_000, autoReconnect: false, maxRetries: 0, ...(tls && { tls: tls as never }) },
    );
    try {
      return await work((name, ...rest) => client.send(name!, rest));
    } catch (error) {
      const denied = (code: string, message: string) => /AUTHENTICATION|WRONGPASS|NOAUTH/.test(`${code} ${message}`);
      throw fromDriver(title, error, denied, [password, own.password]);
    } finally {
      client.close();
    }
  };
  /** Users are not copied between servers, so each one has to be told. */
  const everywhere = async <T>(login: Partial<typeof own>, work: (call: Call) => Promise<T>) => {
    const nodes = await as({}, async (call) => {
      const cluster = await call("CLUSTER", "NODES").catch(() => "");
      const found = [...String(cluster).matchAll(/^\S+ \[?([^\s,@]*?)\]?:(\d+)\S* (\S+)/gm)]
        .filter(([, , , flags = ""]) => !/myself|fail|noaddr|handshake/.test(flags))
        .map(([, host, port]) => ({ host: host!, port: Number(port) }));
      if (cluster) return found;
      const copies = String(await call("INFO", "replication").catch(() => ""));
      return [...copies.matchAll(/^slave\d+:ip=([^,]+),port=(\d+),state=online/gm)].map(([, host, port]) => ({
        host: host!,
        port: Number(port),
      }));
    });
    // The one that people wrote down comes last: when it knows the user, all of them do.
    for (const node of nodes) await as(login, work, node);
    return as(login, work);
  };
  const service: Service = {
    check: () => as({}, async (call) => String(await call("ACL", "WHOAMI"))),
  };
  return Object.assign(service, { as, everywhere, at: { host, port, tls: settings.tls !== "off" } });
}
type Redis = ReturnType<typeof redisConnection>;

/** After a restart the server knows what is in its file. Without a file there is nothing to do. */
const keep = async (call: Call) => {
  await call("ACL", "SAVE").catch(() => call("CONFIG", "REWRITE").catch(() => undefined));
};
const change = (service: Redis, user: string, ...rules: string[]) =>
  service.everywhere({}, async (call) => {
    await call("ACL", "SETUSER", user, ...rules);
    await keep(call);
  });
export const redisDynamic = issuing<Redis, "redis">("redis", {
  issuer: (service, { rights, keys, rule }) => ({
    async issue(grant) {
      const { name, password } = grant;
      const rules =
        rights === "own"
          ? rule!.split(/\s+/)
          : [`~${keys}`, "+@connection", "+@read", ...(rights === "write" ? ["+@write"] : []), "-@dangerous"];
      await change(service, name, "reset", "on", `>${password}`, ...rules);
      const { host, port, tls } = service.at;
      const url = address(tls ? "rediss" : "redis", grant, host, port);
      return { fields: { url, username: name, password, host, port: String(port) } };
    },
    // This closes its connections too.
    remove: ({ name }) =>
      service.everywhere({}, async (call) => {
        await call("ACL", "DELUSER", name);
        await keep(call);
      }),
  }),
});
export const redisRotation = rotating<Redis, "redis-credentials">("redis-credentials", {
  rotor: (service) => ({
    how: "turns",
    set: (account, password) => change(service, account, "resetpass", `>${password}`),
    add: (account, password) => change(service, account, `>${password}`),
    drop: (account, password) =>
      change(service, account, `<${password}`).catch((error) => {
        // It does not have that password.
        if (!/no such password|ENOENT|not exist/i.test(error.message)) throw error;
      }),
    check: (user, password) =>
      service
        .everywhere({ user, password }, (call) => call("ACL", "WHOAMI"))
        .then(
          () => undefined,
          (error) => {
            // Whoever may not ask for its own name has signed in all the same.
            if (!/NOPERM/.test(error.message)) throw error;
          },
        ),
    fields: (username, password) => ({ username, password }),
  }),
  choices: {
    accounts: ({ as }) =>
      as({}, async (call) => {
        const [me, all] = [await call("ACL", "WHOAMI"), (await call("ACL", "USERS")) as string[]];
        return named(all.filter((user) => user !== me && !user.startsWith("hirz_")).sort());
      }),
  },
});
