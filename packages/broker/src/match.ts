import type { OpenService, OpenSession } from "@hirz/contracts";

export type At = { host: string; port: number /** Not known before the first byte came. */; tls?: boolean };
/** `*.example.com:8443` against a place. A star is one part of the name. Without `http://` it is about TLS. */
export function hostFits(pattern: string, { host, port, tls }: At): boolean {
  const plain = pattern.startsWith("http://");
  if (tls !== undefined && tls === plain) return false;
  const [name = "", own = plain ? "80" : "443"] = pattern.replace("http://", "").split(":");
  if (Number(own) !== port) return false;
  // Two stars are any number of parts. Only the accounts of clouds need that, whose hosts are named after everything.
  if (name.startsWith("**.")) return host.endsWith(name.slice(2)) && host.length > name.length - 2;
  if (!name.startsWith("*.")) return name === host;
  const rest = name.slice(1);
  return host.endsWith(rest) && host.length > rest.length && !host.slice(0, -rest.length).includes(".");
}
const weight = (pattern: string) => (pattern.includes("*") ? 0 : 1000) + pattern.length;

/** `/repos` covers `/repos/a` and not `/repositories`. */
export const pathFits = (prefixes: readonly string[], path: string) =>
  !prefixes.length ||
  prefixes.some((prefix) => {
    const plain = prefix.replace(/\/$/, "");
    return path === plain || path === prefix || path.startsWith(`${plain}/`);
  });
/** Servers disagree about what these mean, so a rule about paths could be walked around with them. */
export const isOdd = (path: string) =>
  /%2f|%5c|%2e|%00|%25|\\|\/\/|;|\/\.{1,2}(\/|$)/i.test(path) || [...path].some((c) => c < "!" || c > "~");

export const serviceNamed = (session: OpenSession, name: string) =>
  session.services.find((service) => service.name === name);
/** Every service of this place, the most exact one first. */
export function servicesAt(session: OpenSession, at: At): OpenService[] {
  const found: { service: OpenService; exact: number }[] = [];
  for (const service of session.services) {
    const fitting = service.http?.hosts.filter((pattern) => hostFits(pattern, at)) ?? [];
    if (fitting.length) found.push({ service, exact: Math.max(...fitting.map(weight)) });
  }
  // An MCP server is one address at a host, and the rest of the host may be an API.
  const rank = ({ service, exact }: (typeof found)[number]) => exact * 2 + (service.kind === "mcp" ? 1 : 0);
  return found.sort((a, b) => rank(b) - rank(a)).map(({ service }) => service);
}
/** Nothing is put in there, so it does not matter how it is spoken to. */
export const letThrough = (session: OpenSession, at: At) => session.elsewhere === "open" || !isUnnamed(session, at);
/** The bundle does not name this place as one to let through. */
export const isUnnamed = (session: OpenSession, { host, port }: At) =>
  !session.hosts.some(
    (pattern) => hostFits(pattern, { host, port }) || (port === 80 && hostFits(pattern, { host, port: 443 })),
  );

export type Asked = { method: string; path: string; tools: (string | null)[] };
type Narrow = { methods: string[]; paths: string[]; tools: string[] };
/** Whether a rule about some of the requests is about this one. An empty list is about all. */
export const isAbout = ({ methods, paths, tools }: Narrow, { method, path, tools: called }: Asked) =>
  (!methods.length || methods.includes(method)) &&
  // What cannot be read clearly is always about it.
  (!paths.length || isOdd(path) || pathFits(paths, path)) &&
  (!tools.length || called.some((tool) => tool === null || tools.includes(tool)));
