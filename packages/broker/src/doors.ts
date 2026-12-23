import { connect, createServer, type Server } from "node:net";
import { inside } from "./proxy";

export type Way = {
  host: string;
  port: number;
  token: string;
  /** The address that it is opened at. This machine only, when left out. */
  listen?: string;
};
/**
 * A port on this machine that leads through the proxy to one database or
 * server. Programs that know nothing of proxies use it as if it were there.
 */
export async function door(way: Way, service: string): Promise<{ port: number; close(): void }> {
  const server: Server = createServer({ pauseOnConnect: true }, (near) => {
    const far = connect(way.port, way.host);
    const end = () => {
      near.destroy();
      far.destroy();
    };
    for (const side of [near, far]) side.on("error", end).on("close", end);
    far.once("connect", () => {
      const proof = Buffer.from(`agent:${way.token}`).toString("base64");
      far.write(
        `CONNECT ${service}${inside}:1 HTTP/1.1\r\nHost: ${service}${inside}\r\nProxy-Authorization: Basic ${proof}\r\n\r\n`,
      );
    });
    let head = Buffer.alloc(0);
    const listen = (part: Buffer) => {
      head = Buffer.concat([head, part]);
      const at = head.indexOf("\r\n\r\n");
      if (at < 0) return head.length > 16_384 ? end() : undefined;
      far.off("data", listen);
      if (!head.subarray(0, 12).toString().endsWith(" 200")) return end();
      const rest = head.subarray(at + 4);
      if (rest.length) near.write(rest);
      far.pipe(near);
      near.pipe(far);
    };
    far.on("data", listen);
  });
  await new Promise<void>((done, fail) => server.once("error", fail).listen(0, way.listen ?? "127.0.0.1", done));
  return { port: (server.address() as { port: number }).port, close: () => void server.close() };
}
