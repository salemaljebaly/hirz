import { ApiError, type Caller, client, contract } from "@hirz/contracts";
import { machineToken, type SignIn } from "@hirz/machine";
import type { Kubernetes } from "./kubernetes";
import { paths } from "./kubernetes";
import type { PullSpec } from "./schema";

/** A mistake of the person who wrote the object. Trying again does not help until it is changed. */
export class Mistake extends Error {}
export const agentName = "hirz-operator";

export type Access = { key: string; call: Caller; token: (fresh?: boolean) => Promise<string>; server: string };
/** Signs in for the objects of a namespace, only ever with what that namespace itself holds. */
export function accesses(cluster: Kubernetes, home: string, allowed: string[]) {
  const held = new Map<string, Access>();
  return async (namespace: string, spec: Pick<PullSpec, "server" | "signIn">): Promise<Access> => {
    const server = (spec.server ?? home).replace(/\/$/, "");
    // Else whoever may write an object could have the token of a service account sent anywhere.
    if (server !== home && !allowed.includes(server))
      throw new Mistake(`This operator does not talk to ${server}. Add it to HIRZ_OTHER_SERVERS.`);
    const { machine, serviceAccount, audience, clientSecret } = spec.signIn;
    let way: SignIn;
    let version = "";
    if (clientSecret) {
      const secret = await cluster.get(paths.secret(namespace, clientSecret));
      const read = (name: string) => Buffer.from(secret?.data?.[name] ?? "", "base64").toString();
      if (!read("clientId") || !read("clientSecret"))
        throw new Mistake(`The Secret ${clientSecret} has to hold clientId and clientSecret.`);
      version = secret!.metadata.resourceVersion!;
      way = { way: "universal", machine: read("clientId"), secret: read("clientSecret") };
    } else {
      const makeToken = async () => {
        const body = {
          apiVersion: "authentication.k8s.io/v1",
          kind: "TokenRequest",
          spec: { expirationSeconds: 600, ...(audience && { audiences: [audience] }) },
        };
        return (await cluster.create(paths.token(namespace, serviceAccount), body)).status.token as string;
      };
      way = { way: "kubernetes", machine: machine!, makeToken };
    }
    const key = JSON.stringify([server, namespace, way.machine, serviceAccount, audience, clientSecret, version]);
    const known = held.get(key);
    if (known) return known;
    const token = machineToken(way, server);
    const send = client({ url: server, token: () => token(), agent: agentName });
    const call: Caller = async (route, ...input) => {
      try {
        return await send(route, ...input);
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 401)) throw error;
        await token(true);
        return send(route, ...input);
      }
    };
    const access = { key: JSON.stringify([server, way.machine]), call, token, server };
    if (held.size > 5000) held.clear();
    held.set(key, access);
    return access;
  };
}

/** Every value of a folder, with imports and references. Personal values are never asked for. */
export async function readValues(
  call: Caller,
  { project, environment, path }: { project: string; environment: string; path: string },
  resolve: boolean,
) {
  const { items } = await call(
    contract.secrets.list,
    { project, query: { environment, path, reveal: true, resolve } },
    { signal: AbortSignal.timeout(20_000) },
  );
  const values: Record<string, string> = {};
  for (const item of items) if (item.value !== null) values[item.name] = item.value;
  // The value of a file is in base64. Whoever gets it as a file gets what is in it.
  const files = new Set(items.filter(({ file }) => file).map(({ name }) => name));
  return { values, items, files };
}
