import { BlockList, isIP } from "node:net";

/** `::ffff:10.0.0.1`, `0:0:0:0:0:ffff:a00:1` and `10.0.0.1` are the same machine. */
export function plainAddress(address: string): string {
  const trimmed = address
    .trim()
    .replace(/^\[|\]$/g, "")
    .replace(/%.*$/, "")
    .toLowerCase();
  if (isIP(trimmed) !== 6) return trimmed;
  // There are many ways to write one address. A URL knows the shortest.
  const short = new URL(`http://[${trimmed}]`).hostname.slice(1, -1);
  const hex = short.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (!hex) return short;
  const [high, low] = [Number.parseInt(hex[1]!, 16), Number.parseInt(hex[2]!, 16)];
  return [high >> 8, high & 255, low >> 8, low & 255].join(".");
}

export function inNetworks(address: string, networks: readonly string[]): boolean {
  const ip = plainAddress(address);
  const family = isIP(ip);
  if (!family) return false;
  const kind = family === 6 ? "ipv6" : "ipv4";
  return networks.some((network) => {
    const [base = "", bits] = network.split("/");
    const start = plainAddress(base);
    if (isIP(start) !== family) return false;
    const list = new BlockList();
    let length = bits === undefined ? (family === 6 ? 128 : 32) : Number(bits);
    if (bits !== undefined && family === 4 && isIP(base) === 6) length -= 96;
    list.addSubnet(start, Math.max(0, length), kind);
    return list.check(ip, kind);
  });
}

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
  "::/96",
  "64:ff9b::/96",
  "64:ff9b:1::/48",
  "100::/64",
  "2001::/23",
  "2001:db8::/32",
  "2002::/16",
  "fc00::/7",
  "fe80::/10",
  "fec0::/10",
  "ff00::/8",
];
export const isInside = (address: string) => inNetworks(address, inside);

/**
 * The address of the caller. Only as many forwarding hops are believed as the
 * operator has proxies; everything further left can be typed by anybody.
 */
export function callerAddress(direct: string | undefined, forwarded: string | null, trustedProxies: number): string {
  const own = plainAddress(direct ?? "0.0.0.0");
  if (!trustedProxies || !forwarded) return own;
  const hops = [...forwarded.split(",").map(plainAddress), own];
  const chosen = hops[Math.max(0, hops.length - 1 - trustedProxies)]!;
  return isIP(chosen) ? chosen : own;
}
