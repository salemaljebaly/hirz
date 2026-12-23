import { networkInterfaces } from "node:os";
import { gatewayInstances } from "@hirz/db";
import { makeRelay, type RelayData } from "@hirz/tunnel";
import { eq } from "drizzle-orm";
import type { Services } from "./core/context";
import type { Api } from "./core/server";
import { relaySecret } from "./core/way";

/** Where other copies of the server find this one. */
function ownAddress(port: number) {
  const all = Object.values(networkInterfaces()).flatMap((list) => list ?? []);
  const found = all.find(({ internal, family }) => !internal && family === "IPv4") ?? all.find((one) => !one.internal);
  const host = found?.address ?? "127.0.0.1";
  return `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
}

/** Answers requests, and is the relay for gateways unless one runs on its own. */
export function listen(services: Services, http: Api["http"], port: number) {
  const { settings, system, log } = services;
  const relay = makeRelay(relaySecret(settings), (id) =>
    system
      .update(gatewayInstances)
      .set({ relay: ownAddress(server.port!) })
      .where(eq(gatewayInstances.id, id))
      .catch((error) => log.error("A gateway could not be noted", { gateway: id, error })),
  );
  const server: Bun.Server<RelayData> = Bun.serve<RelayData>({
    port,
    hostname: "0.0.0.0",
    idleTimeout: 60,
    fetch(request, self) {
      const answer = settings.HIRZ_RELAY_URL ? false : relay.take(request, self);
      return answer === false ? http.fetch(request, self) : answer;
    },
    websocket: relay.websocket,
  });
  services.closing.push(async () => relay.stop());
  return server;
}
