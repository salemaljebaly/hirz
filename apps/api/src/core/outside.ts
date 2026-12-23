import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { environment, type Settings } from "@hirz/config";
import type { Fetch, Reach } from "@hirz/providers";
import { Refusal } from "./errors";
import { inNetworks, plainAddress } from "./network";

/** Networks that are not the internet: this machine, private ranges, link-local with its metadata services, and the rest. */
const inside = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/3",
  "::/127",
  "64:ff9b::/96",
  "100::/64",
  "2001:db8::/32",
  "2002::/16",
  "fc00::/7",
  "fe80::/10",
  "ff00::/8",
];
export const isInside = (address: string) => inNetworks(address, inside);

export type Lookup = (host: string) => Promise<string[]>;
const resolve: Lookup = async (host) => (await lookup(host, { all: true })).map(({ address }) => address);

/** The addresses of a host, after a check that none of them is inside. */
export async function outsideAddresses(host: string, settings: Settings, find: Lookup = resolve): Promise<string[]> {
  const plain = plainAddress(host);
  let found: string[];
  try {
    found = isIP(plain) ? [plain] : await find(host);
  } catch {
    throw new Refusal("provider_failed", `${host} has no address.`);
  }
  if (!settings.HIRZ_ALLOW_PRIVATE_TARGETS && (!found.length || found.some(isInside)))
    throw new Refusal("not_allowed", `${host} is inside a private network. Whoever runs this server can allow it.`);
  return found;
}

/**
 * A request to an address that a customer typed. The name is looked up once,
 * checked, and the connection goes to the address that was checked, so a name
 * that answers differently the second time gains nothing. Redirects are not
 * followed: they would lead past the check.
 */
export const outside =
  (settings: Settings, find?: Lookup): Fetch =>
  async (input, init: RequestInit & { tls?: { ca?: string } } = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const request = input instanceof Request ? input : new Request(input, init);
    const free = settings.HIRZ_ALLOW_PRIVATE_TARGETS;
    if (url.protocol !== "https:" && !(free && url.protocol === "http:"))
      throw new Refusal("not_allowed", "Only addresses that start with https:// can be called.");
    const { tls } = init;
    const options = {
      redirect: "manual" as const,
      signal: init.signal ?? AbortSignal.timeout(15_000),
      ...(tls && { tls }),
    };
    const [address] = await outsideAddresses(url.hostname, settings, find);
    // A proxy looks names up itself, so there the check above is all that can be done.
    if (free || environment().HTTPS_PROXY) return fetch(request, options);
    const host = url.host;
    const name = url.hostname;
    url.hostname = isIP(address!) === 6 ? `[${address}]` : address!;
    const headers = new Headers(request.headers);
    headers.set("host", host);
    return fetch(url, {
      ...options,
      method: request.method,
      headers,
      ...(request.body && { body: await request.arrayBuffer() }),
      tls: { ...tls, serverName: name },
    } as RequestInit);
  };

/** The same check for drivers of databases and other programs that open connections themselves. */
export const reachOutside =
  (settings: Settings, find?: Lookup): Reach =>
  async (host, port) => ({ host: (await outsideAddresses(host, settings, find))[0]!, port });
