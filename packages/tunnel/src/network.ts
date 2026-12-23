import { BlockList, isIP } from "node:net";

/** `::ffff:10.0.0.1` and `10.0.0.1` are the same machine. */
export function plainAddress(address: string): string {
  const trimmed = address
    .trim()
    .replace(/^\[|\]$/g, "")
    .replace(/%.*$/, "")
    .toLowerCase();
  const mapped = trimmed.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return mapped[1]!;
  const hex = trimmed.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (!hex) return trimmed;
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
