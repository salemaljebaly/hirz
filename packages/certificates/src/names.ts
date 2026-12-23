import { isIP, isIPv6 } from "node:net";
import { domainToASCII } from "node:url";

export type NameType = "dns" | "ip" | "email" | "url";
export const typeOf = (name: string): NameType =>
  isIP(name) ? "ip" : /^[a-z][a-z0-9+.-]*:/i.test(name) ? "url" : name.includes("@") ? "email" : "dns";

const label = /^(?!-)[a-z0-9_-]{1,63}(?<!-)$/;
/** The name the way it stands in a certificate, or nothing when no certificate can have it. */
export function cleanName(text: string): string | undefined {
  const name = text.trim();
  switch (typeOf(name)) {
    case "ip":
      return isIPv6(name) ? new URL(`http://[${name}]`).hostname.slice(1, -1) : name;
    case "url":
      return URL.canParse(name) && /^[\x21-\x7e]+$/.test(name) ? name : undefined;
    case "email": {
      const [, user, host] = /^([^\s@]+)@([^\s@]+)$/.exec(name) ?? [];
      const domain = host && cleanName(host);
      return domain && !domain.startsWith("*") && /^[\x21-\x7e]+$/.test(user!) ? `${user}@${domain}` : undefined;
    }
    default: {
      const star = name.startsWith("*.") ? "*." : "";
      const rest = domainToASCII(name.slice(star.length).replace(/\.$/, "")).toLowerCase();
      return rest.length <= 253 && rest.split(".").every((part) => label.test(part)) ? `${star}${rest}` : undefined;
    }
  }
}

const bitsOf = (address: string): string => {
  if (!isIPv6(address))
    return address
      .split(".")
      .map((part) => Number(part).toString(2).padStart(8, "0"))
      .join("");
  const [head = "", tail] = cleanName(address)!.split("::");
  const parts = (text: string | undefined) => (text ? text.split(":") : []);
  const [first, last] = [parts(head), parts(tail)];
  const middle = tail === undefined ? [] : Array<string>(8 - first.length - last.length).fill("0");
  return [...first, ...middle, ...last].map((part) => Number.parseInt(part, 16).toString(2).padStart(16, "0")).join("");
};
const inRange = (address: string, range: string) => {
  const [network = "", length] = range.split("/");
  if (isIPv6(address) !== isIPv6(network)) return false;
  const bits = bitsOf(network);
  return bitsOf(address).startsWith(bits.slice(0, Number(length ?? bits.length)));
};

/**
 * What an authority may sign for: `shop.internal` with everything below it,
 * `10.0.0.0/8`, `@example.com`. An empty list means anything.
 */
export type Limits = { permitted: string[]; excluded: string[] };
export const limitType = (limit: string): NameType =>
  isIP(limit.split("/")[0]!) ? "ip" : limit.startsWith("@") ? "email" : "dns";
/** One entry the way it is kept, or nothing when it is none. */
export function cleanLimit(text: string): string | undefined {
  const limit = text.trim();
  const type = limitType(limit);
  if (type === "ip") {
    const [network = "", length] = limit.split("/");
    const most = isIPv6(network) ? 128 : 32;
    if (length !== undefined && !(/^\d{1,3}$/.test(length) && Number(length) <= most)) return;
    return `${cleanName(network)}/${length ?? most}`;
  }
  const name = cleanName(limit.replace(/^@|^\*\.|^\./, ""));
  if (!name || name.startsWith("*") || typeOf(name) !== "dns") return;
  return type === "email" ? `@${name}` : name;
}
const below = (name: string, domain: string) => name === domain || name.endsWith(`.${domain}`);
function matches(name: string, limit: string) {
  const type = limitType(limit);
  const own = typeOf(name);
  if (type === "ip") return own === "ip" && inRange(name, limit);
  if (type === "email") return own === "email" && name.split("@")[1] === limit.slice(1);
  if (own === "url") return below(new URL(name).hostname.toLowerCase(), limit);
  return own === "dns" && below(name.replace(/^\*\./, ""), limit);
}
/** The names that these limits do not allow. */
export const outside = (names: string[], { permitted, excluded }: Limits) =>
  names.filter(
    (name) =>
      (permitted.length > 0 && !permitted.some((limit) => matches(name, limit))) ||
      excluded.some((limit) => matches(name, limit)) ||
      // The star would also stand for a part that is not allowed.
      (name.startsWith("*.") && excluded.some((limit) => limitType(limit) === "dns" && below(limit, name.slice(2)))),
  );
/** Whether everything that `inner` allows is allowed by `outer` too. */
export const narrower = (inner: Limits, outer: Limits) =>
  !outer.permitted.length ||
  (inner.permitted.length > 0 &&
    inner.permitted.every((limit) => {
      const type = limitType(limit);
      return outer.permitted.some((wide) => {
        if (limitType(wide) !== type) return false;
        if (type === "dns") return below(limit, wide);
        if (type === "email") return limit === wide;
        const [network = "", length] = limit.split("/");
        return Number(length) >= Number(wide.split("/")[1]) && inRange(network, wide);
      });
    }));
