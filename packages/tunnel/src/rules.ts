import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { Goal } from "./ask";
import { TunnelError } from "./line";
import { inNetworks, isInside, plainAddress } from "./network";

/** The machine itself, and where clouds tell a machine its own credentials. Open only to who names them. */
const special = [
  "0.0.0.0/8",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "168.63.129.16/32",
  "100.100.100.200/32",
  "224.0.0.0/3",
  "::/96",
  "fe80::/10",
  "fd00:ec2::/32",
  "fd20:ce::/32",
  "ff00::/8",
];
type Rule = { name?: RegExp; network?: string; port?: number; internet?: boolean };
/** `db.internal:5432`, `*.internal`, `10.0.0.0/8:5432`, `[fd00::/8]:5432`, or `internet` for all that is in no private network. */
export function readRule(text: string): Rule {
  if (text.trim() === "internet") return { internet: true };
  const [, inner, outer, port] = /^(?:\[([^\]]+)\]|([^:]+(?::[^:]*:[^\]]*)?))(?::(\d+))?$/.exec(text.trim()) ?? [];
  const what = inner ?? outer;
  if (!what || Number(port) > 65_535) throw new Error(`${text} is not a rule. Write name:port or network:port.`);
  const place = isIP(what.split("/")[0]!)
    ? { network: what }
    : { name: new RegExp(`^${what.toLowerCase().replaceAll(".", "\\.").replaceAll("*", "[^.]+(?:\\.[^.]+)*")}$`) };
  return { ...place, ...(port && { port: Number(port) }) };
}
export type Lookup = (host: string) => Promise<string[]>;
const resolve: Lookup = async (host) => (await lookup(host, { all: true })).map(({ address }) => address);
/** Where to go for this goal, when whoever runs the gateway allows it. The server has no say in it. */
export async function allowed(rules: Rule[], { host, port }: Goal, find: Lookup = resolve): Promise<string> {
  const plain = plainAddress(host);
  let found: string[];
  try {
    found = isIP(plain) ? [plain] : (await find(host)).map(plainAddress);
  } catch {
    throw new TunnelError("unreachable", `The gateway finds no address for ${host}.`);
  }
  const fits = (address: string) =>
    rules.length
      ? rules.some(
          (rule) =>
            (rule.port === undefined || rule.port === port) &&
            (rule.internet
              ? !isInside(address)
              : rule.name
                ? rule.name.test(host.toLowerCase())
                : inNetworks(address, [rule.network!])),
        )
      : !inNetworks(address, special);
  if (!found.length || !found.every(fits))
    throw new TunnelError(
      "refused",
      `The gateway does not allow ${host}:${port}. Its --allow rules say where it may go.`,
    );
  return found[0]!;
}
