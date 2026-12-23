import { isIP } from "node:net";
import { cleanName, typeOf, usualPorts } from "@hirz/certificates";

/** So that one search ends in minutes, and so that nobody scans the internet from here. */
export const mostPlaces = 20_000;
type Target = { host: string; port: number };

const numberOf = (address: string) => address.split(".").reduce((all, part) => all * 256 + Number(part), 0);
const addressOf = (number: number) => [24, 16, 8, 0].map((shift) => Math.floor(number / 2 ** shift) % 256).join(".");

export class TargetProblem extends Error {}
const no = (text: string, why: string) => new TargetProblem(`${text.slice(0, 100)} ${why}`);

/** The hosts behind one line, and how many addresses it stands for. */
function hostsOf(text: string): { hosts: () => string[]; count: number } {
  const single = (host: string) => ({ hosts: () => [host], count: 1 });
  const between = (first: number, last: number) => ({
    hosts: () => Array.from({ length: last - first + 1 }, (_, i) => addressOf(first + i)),
    count: last - first + 1,
  });
  const [start = "", length] = text.split("/");
  if (length !== undefined) {
    if (isIP(start) === 6) throw no(text, "is a range of IPv6 addresses. Those are too many: write single ones.");
    if (isIP(start) !== 4 || !/^\d{1,2}$/.test(length) || Number(length) > 32) throw no(text, "is not a range.");
    const size = 2 ** (32 - Number(length));
    const first = Math.floor(numberOf(start) / size) * size;
    // The first and the last of a network are nobody's address.
    return size > 2 ? between(first + 1, first + size - 2) : between(first, first + size - 1);
  }
  const [from = "", to] = text.split("-");
  if (to !== undefined && isIP(from) === 4) {
    const end = isIP(to) === 4 ? to : `${from.split(".").slice(0, 3).join(".")}.${to}`;
    if (isIP(end) !== 4 || numberOf(end) < numberOf(from)) throw no(text, "is not a range.");
    return between(numberOf(from), numberOf(end));
  }
  const name = cleanName(text);
  if (!name || name.startsWith("*") || !["dns", "ip"].includes(typeOf(name)))
    throw no(text, "is not a name, an address or a range of addresses.");
  return single(name);
}

/** Every place that is meant, once. */
export function targetsOf(lines: string[], ports: number[]): { places: Target[]; ranges: boolean } {
  const usual = ports.length ? [...new Set(ports)] : usualPorts;
  let count = 0;
  let ranges = false;
  const places = new Map<string, Target>();
  const all = lines.map((line) => {
    // Three forms with a port: name:443, 10.0.0.1:443, [::1]:443.
    const [, inside, outside, own] = /^(?:\[([^\]]+)\]|([^:]+))(?::(\d{1,5}))?$/.exec(line) ?? [];
    const text = inside ?? outside ?? line;
    if (own && (Number(own) < 1 || Number(own) > 65535)) throw no(line, "has no port that exists.");
    const given = hostsOf(text);
    ranges ||= given.count > 1;
    const wanted = own ? [Number(own)] : usual;
    count += given.count * wanted.length;
    return { ...given, wanted };
  });
  if (count > mostPlaces)
    throw new TargetProblem(
      `These are ${count} places: addresses times ports. One search may look at ${mostPlaces}. Make two of it, or name fewer ports.`,
    );
  for (const { hosts, wanted } of all)
    for (const host of hosts()) for (const port of wanted) places.set(`${host} ${port}`, { host, port });
  return { places: [...places.values()], ranges };
}
