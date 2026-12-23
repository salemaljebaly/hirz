import type { AddressInfo } from "node:net";
import { createServer, type TLSSocket } from "node:tls";
import { kmipCertificates, kmipClients } from "@hirz/db";
import { KmipError, Messages } from "@hirz/kmip";
import { and, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import type { Services } from "../../core/context";
import { Uses } from "../keys/engine";
import { issue, kmipAuthority } from "./authority";
import { kmipNames } from "./index";
import { answer, refusal } from "./messages";
import type { Client } from "./operations";

const DAY = 86_400_000;
/** Its own certificate is good for ninety days, and a new one is taken every day. */
const ownDays = 90;
const mostBytes = 1024 * 1024;
const mostConnections = 1000;
const idle = 10 * 60_000;

/**
 * Databases and storage systems come here for their keys, each with its own
 * certificate. It is looked up for every message, so taking a client away
 * works at once, also on a connection that is open.
 */
export async function serveKmip(services: Services, port: number): Promise<{ port: number; stop(): Promise<void> }> {
  const { settings, system, log } = services;
  const authority = await kmipAuthority(services);
  const names = kmipNames(settings);
  const own = async () => {
    const { key, certificate } = await issue(authority, { name: names[0]!, names, days: ownDays, for: "server" });
    return { key, cert: `${certificate}${authority.certificate}`, ca: authority.certificate };
  };
  const uses = new Uses(services.app, log);

  const clientOf = async (fingerprint: string, address: string): Promise<Client | undefined> => {
    const [found] = await system
      .select({ client: kmipClients })
      .from(kmipCertificates)
      .innerJoin(kmipClients, eq(kmipClients.id, kmipCertificates.clientId))
      .where(and(eq(kmipCertificates.fingerprint, fingerprint), gt(kmipCertificates.expiresAt, sql`now()`)));
    if (!found) return;
    const { client } = found;
    if (!client.lastUsedAt || Date.now() - client.lastUsedAt.getTime() > 60_000 || client.lastAddress !== address)
      await system
        .update(kmipClients)
        .set({ lastUsedAt: sql`now()`, lastAddress: address })
        .where(
          and(
            eq(kmipClients.id, client.id),
            or(isNull(kmipClients.lastUsedAt), lt(kmipClients.lastUsedAt, sql`now() - interval '1 second'`)),
          ),
        );
    return client;
  };

  const open = new Set<TLSSocket>();
  const working = new Set<Promise<void>>();
  const server = createServer(
    { ...(await own()), requestCert: true, rejectUnauthorized: true, minVersion: "TLSv1.2", handshakeTimeout: 10_000 },
    (socket) => {
      const fingerprint = socket.getPeerCertificate()?.fingerprint256;
      const ip = (socket.remoteAddress ?? "").replace(/^::ffff:/, "");
      if (!socket.authorized || !fingerprint) return void socket.destroy();
      open.add(socket);
      socket.setTimeout(idle, () => socket.destroy());
      socket.on("error", () => socket.destroy());
      socket.on("close", () => open.delete(socket));
      const messages = new Messages(mostBytes);
      const take = async (part: Buffer) => {
        try {
          for (const request of messages.add(part)) {
            const client = await clientOf(fingerprint, ip);
            if (!client)
              throw new KmipError(
                "authenticationNotSuccessful",
                "This client was taken away, or its certificate ended.",
              );
            socket.write(await answer({ services, uses, client, ip }, request));
          }
        } catch (error) {
          if (!(error instanceof KmipError)) log.error("A KMIP connection failed", { error });
          const said =
            error instanceof KmipError ? error : new KmipError("generalFailure", "Something went wrong here.");
          socket.end(refusal(said));
        }
      };
      let last: Promise<void> = Promise.resolve();
      socket.on("data", (part: Buffer) => {
        // One after the other, and nothing more is read before this is answered.
        socket.pause();
        const work = last.then(() => take(part)).finally(() => void (socket.destroyed || socket.resume()));
        last = work;
        working.add(work);
        void work.finally(() => working.delete(work));
      });
    },
  );
  server.maxConnections = mostConnections;
  server.on("tlsClientError", (error) => log.info("A KMIP client was not let in", { reason: error.message }));
  const renewal = setInterval(
    () =>
      void own()
        .then((next) => server.setSecureContext(next))
        .catch((error) => log.error("The certificate of the KMIP server could not be renewed", { error })),
    DAY,
  );
  renewal.unref();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "0.0.0.0", resolve);
  });
  server.on("error", (error) => log.error("The KMIP server has a problem", { error }));
  return {
    port: (server.address() as AddressInfo).port,
    async stop() {
      clearInterval(renewal);
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      await Promise.all(working);
      for (const socket of open) socket.destroy();
      await closed;
      await uses.stop();
    },
  };
}
