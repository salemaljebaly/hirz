import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Authority, newPair } from "@hirz/certificates";
import { scratch } from "./scratch";

/** HTTPS in front of a server, the way everybody runs it. The certificate is from an authority that only the test knows. */
export async function secured(to: string) {
  const authority = await Authority.make("Front");
  const { key, publicKey } = await newPair("ecdsa-p256");
  const cert = authority.sign({ name: "localhost", names: ["localhost"], for: "server", key: publicKey, days: 2 });
  const ca = join(scratch("hirz-front"), "front.pem");
  writeFileSync(ca, authority.certificate);
  const front = Bun.serve({
    port: 0,
    tls: { key, cert },
    async fetch(request) {
      const { pathname, search } = new URL(request.url);
      const body = request.body && (await request.arrayBuffer());
      const answer = await fetch(to + pathname + search, {
        method: request.method,
        headers: request.headers,
        body,
        redirect: "manual",
      });
      return new Response(answer.body, answer);
    },
  });
  return { url: `https://localhost:${front.port}`, host: `localhost:${front.port}`, ca, stop: () => front.stop(true) };
}
