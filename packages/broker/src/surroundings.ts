import { rootCertificates } from "node:tls";
import type { Answer, contract } from "@hirz/contracts";

export type SetUp = Answer<typeof contract.broker.setUp>;
type Door = { service: string; host: string; port: number };
const schemes: Record<string, string> = { postgresql: "postgresql", mysql: "mysql", redis: "redis" };

const nameIn = (place: string) =>
  new URL(place.includes("://") ? place : `https://${place}`.replace("*", "any")).hostname;

/** The public authorities and the one of the proxy, for programs that take one file and nothing else. */
export const bundleOf = (own: string) => `${rootCertificates.join("\n")}\n${own}`;

/**
 * What the program of an agent finds in its environment. Nothing in it opens
 * anything but the proxy.
 */
export function surroundings(
  setUp: SetUp,
  to: {
    /** Where the proxy is, as the agent sees it. */
    proxy: string;
    token: string;
    /** Paths to the certificate of the proxy, alone and together with the public ones. */
    certificate: string;
    bundle: string;
    /** The file with the MCP servers. */
    mcp: string;
    doors: Door[];
  },
): Record<string, string> {
  const url = new URL(to.proxy);
  url.username = "agent";
  url.password = to.token;
  const proxy = url.href.replace(/\/$/, "");
  const { certificate, bundle } = to;
  const one = (name: string, value: string) => ({ [name]: value, [name.toLowerCase()]: value });
  // What a service of the bundle is at has to go through the proxy, also when it is on this machine.
  const covered = setUp.services.flatMap(({ about }) => about.split(", ").map(nameIn));
  const near = ["localhost", "127.0.0.1", "::1"].filter((name) => !covered.includes(name));
  const values: Record<string, string> = {
    ...one("HTTPS_PROXY", proxy),
    ...one("HTTP_PROXY", proxy),
    ...one("NO_PROXY", [...new Set([...near, url.hostname])].join(",")),
    // Node reads the lines above only when it is told to.
    NODE_USE_ENV_PROXY: "1",
    NODE_EXTRA_CA_CERTS: certificate,
    DENO_CERT: certificate,
    SSL_CERT_FILE: bundle,
    REQUESTS_CA_BUNDLE: bundle,
    CURL_CA_BUNDLE: bundle,
    GIT_SSL_CAINFO: bundle,
    PIP_CERT: bundle,
    AWS_CA_BUNDLE: bundle,
    CARGO_HTTP_CAINFO: bundle,
    HIRZ_AGENT_PROXY: to.proxy.replace(/\/$/, ""),
    HIRZ_AGENT_TOKEN: to.token,
    HIRZ_MCP_CONFIG: to.mcp,
  };
  for (const service of setUp.services) {
    const door = to.doors.find((one) => one.service === service.name);
    const scheme = schemes[service.kind];
    if (!door || !scheme) continue;
    const name = service.name.toUpperCase().replaceAll("-", "_");
    values[`${name}_URL`] =
      `${scheme}://${scheme === "redis" ? "" : "agent@"}${door.host}:${door.port}${service.database ? `/${encodeURIComponent(service.database)}` : ""}`;
  }
  // Variables of a bundle may name what is known only now.
  const known: Record<string, string> = { token: to.token, proxy: to.proxy.replace(/\/$/, "") };
  for (const { name } of setUp.services) {
    known[`${name}.direct`] = `${known.proxy}/s/${name}`;
    const door = to.doors.find((one) => one.service === name);
    if (!door) continue;
    known[`${name}.host`] = door.host;
    known[`${name}.port`] = String(door.port);
    known[`${name}.url`] = values[`${name.toUpperCase().replaceAll("-", "_")}_URL`] ?? "";
  }
  for (const [name, value] of Object.entries(setUp.variables))
    values[name] = value.replace(/\{([a-z0-9.-]+)\}/g, (text, key: string) => known[key] ?? text);
  return values;
}

/** The MCP servers of a bundle, in the form that most programs of agents read. */
export const mcpConfig = (setUp: SetUp, { proxy, token }: { proxy: string; token: string }) =>
  JSON.stringify(
    {
      mcpServers: Object.fromEntries(
        setUp.services
          .filter(({ kind }) => kind === "mcp")
          .map(({ name }) => [
            name,
            { type: "http", url: `${proxy.replace(/\/$/, "")}/s/${name}`, headers: { "x-hirz-session": token } },
          ]),
      ),
    },
    null,
    2,
  );

/** For the program that everybody calls ssh. Behind each name is a door that only this agent has. */
export const sshConfig = (doors: Door[]) =>
  doors
    .map(
      ({ service, host, port }) =>
        `Host ${service}\n  HostName ${host}\n  Port ${port}\n  User agent\n  StrictHostKeyChecking no\n  UserKnownHostsFile /dev/null\n  LogLevel ERROR\n`,
    )
    .join("\n");
