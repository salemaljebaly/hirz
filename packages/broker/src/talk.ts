import type { Duplex } from "node:stream";
import type { OpenService } from "@hirz/contracts";
import { covering } from "./cover";
import * as mysql from "./mysql";
import { approved, askHook, No } from "./permit";
import * as postgres from "./postgres";
import type { Live, Work } from "./proxy";
import * as redis from "./redis";
import { ssh } from "./ssh";

const databases = {
  postgresql: { join: postgres.postgres, errorFor: postgres.errorFor },
  mysql: { join: mysql.mysql, errorFor: mysql.errorFor },
  redis: { join: redis.redis, errorFor: redis.errorFor },
};

/** A connection to something that does not speak HTTP. The agent signs in with nothing, and the proxy with the credential. */
export async function talk(proxy: Work, live: Live, service: OpenService, near: Duplex): Promise<void> {
  const to = service.socket!;
  const place = `${to.host}:${to.port}${to.database ? `/${to.database}` : ""}`;
  const began = Date.now();
  const log = (outcome: "allowed" | "refused" | "waiting" | "failed", what: string, reason: string | null = null) =>
    proxy.log(live, {
      ...{ service: service.name, method: service.kind.toUpperCase(), target: place, tool: what || null },
      ...{ status: null, outcome, reason, ms: Date.now() - began },
    });
  /** The same questions as for a request. Here one is asked for each connection, and with SSH for each command. */
  const may = async (what: string) => {
    try {
      if (service.problem)
        throw new No(503, "service_unusable", `${service.name} cannot be used: ${service.problem}`, "failed");
      if (service.hook)
        await askHook(live, service, {
          connection: { host: to.host, port: to.port, database: to.database, command: what || null },
        });
      if (service.ask)
        await approved(proxy, live, {
          service: service.id,
          title: `${service.name}: ${what || "connect"}`,
          request: {
            method: service.kind.toUpperCase(),
            url: `${service.kind}://${place}`,
            headers: [],
            body: what,
            bodyIsText: true,
          },
        });
    } catch (error) {
      const { outcome, message } = error instanceof No ? error : { outcome: "failed" as const, message: String(error) };
      log(outcome, what, message);
      throw error;
    }
    log("allowed", what);
  };
  try {
    if (service.kind === "ssh") return await ssh(proxy, live, service, near, proxy.options.sshKey, may);
    const { join } = databases[service.kind as keyof typeof databases];
    const joined = await join(proxy, near, to, () => may(""));
    if (!joined) return;
    const { socket, before, after } = joined;
    const free = live.hold(() => socket.destroy());
    socket.once("close", () => {
      free();
      near.end();
    });
    near.once("close", () => socket.destroy());
    const back = covering(service.hide);
    if (before.length) back.write(before);
    if (after.length) socket.write(after);
    socket.pipe(back).pipe(near);
    near.pipe(socket);
  } catch (error) {
    const { errorFor } = databases[service.kind as keyof typeof databases] ?? {};
    if (!(error instanceof No)) log("failed", "", (error as Error).message);
    if (near.destroyed) return;
    near.end(errorFor?.((error as Error).message));
  }
}
