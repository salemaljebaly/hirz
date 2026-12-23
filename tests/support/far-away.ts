import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { Authority, newPair } from "@hirz/certificates";
import type { Route } from "./clouds";

/**
 * Hosts of the internet on this machine, with certificates that count here. A
 * connection to one of them reaches its stand-in, whatever port it asks for.
 */
export async function farAway(routes: Record<string, Route>) {
  const authority = await Authority.make("Far away");
  const { key, publicKey } = await newPair("ecdsa-p256");
  const names = Object.keys(routes);
  const cert = authority.sign({ name: names[0]!, names, for: "server", key: publicKey, days: 2 });
  const before = getCACertificates("default");
  setDefaultCACertificates([...before, authority.certificate]);
  const seen: string[] = [];
  const server = Bun.serve({
    port: 0,
    tls: { key, cert },
    fetch(request) {
      const url = new URL(request.url);
      const host = request.headers.get("host") ?? "";
      seen.push(`${request.method} https://${host}${url.pathname}`);
      const route = routes[host];
      return route
        ? route(new Request(`https://${host}${url.pathname}${url.search}`, request))
        : new Response("no", { status: 404 });
    },
  });
  return {
    seen,
    reach: async (host: string, port: number) =>
      routes[host] ? { host: "127.0.0.1", port: server.port! } : { host, port },
    stop() {
      setDefaultCACertificates(before);
      return server.stop(true);
    },
  };
}
