import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { environment, type Settings } from "@hirz/config";
import type { Fetch, Reach } from "@hirz/providers";
import { isInside, plainAddress } from "@hirz/tunnel/network";
import { Refusal } from "./errors";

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
    throw new Refusal(
      "not_allowed",
      `${host} is inside a private network. Reach it through a gateway, or whoever runs this server allows it with HIRZ_ALLOW_PRIVATE_TARGETS.`,
    );
  return found;
}

type WithTls = RequestInit & { tls?: { ca?: string } };
/** The request goes to this place, and to the server there it looks as if it had come by the name. */
export async function sendTo(request: Request, init: WithTls, at: { host: string; port: number }, more: object = {}) {
  const url = new URL(request.url);
  const { host, hostname } = url;
  url.hostname = isIP(at.host) === 6 ? `[${at.host}]` : at.host;
  url.port = String(at.port);
  const headers = new Headers(request.headers);
  headers.set("host", host);
  return fetch(url, {
    redirect: "manual",
    signal: init.signal ?? AbortSignal.timeout(15_000),
    method: request.method,
    headers,
    ...(request.body && { body: await request.arrayBuffer() }),
    tls: { ...init.tls, serverName: hostname },
    ...more,
  } as RequestInit);
}
export const portOf = ({ port, protocol }: URL) => Number(port || (protocol === "https:" ? 443 : 80));

/**
 * A request to an address that a customer typed. The name is looked up once,
 * checked, and the connection goes to the address that was checked, so a name
 * that answers differently the second time gains nothing. Redirects are not
 * followed: they would lead past the check.
 */
export const outside =
  (settings: Settings, find?: Lookup): Fetch =>
  async (input, init: WithTls = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const request = input instanceof Request ? input : new Request(input, init);
    const free = settings.HIRZ_ALLOW_PRIVATE_TARGETS;
    if (url.protocol !== "https:" && !(free && url.protocol === "http:"))
      throw new Refusal("not_allowed", "Only addresses that start with https:// can be called.");
    const [address] = await outsideAddresses(url.hostname, settings, find);
    // A proxy looks names up itself, so there the check above is all that can be done.
    if (!free && !environment().HTTPS_PROXY) return sendTo(request, init, { host: address!, port: portOf(url) });
    const { tls } = init;
    const signal = init.signal ?? AbortSignal.timeout(15_000);
    return fetch(request, { redirect: "manual", signal, ...(tls && { tls }) } as RequestInit);
  };

/** The same check for drivers of databases and other programs that open connections themselves. */
export const reachOutside =
  (settings: Settings, find?: Lookup): Reach =>
  async (host, port) => ({ host: (await outsideAddresses(host, settings, find))[0]!, port });
