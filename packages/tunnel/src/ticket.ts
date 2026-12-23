import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Lets somebody through a relay for a while: a gateway to be found under its
 * name, or a server to ask for one. A relay checks it with the secret that it
 * shares with the server, and learns nothing that opens a connection.
 */
type Ticket = { use: "serve" | "ask"; instance: string; until: number };
const mark = (secret: string, body: string) => createHmac("sha256", secret).update(`hirz/relay/${body}`).digest();

export function newTicket(secret: string, use: Ticket["use"], instance: string, seconds: number): string {
  const until = Math.floor(Date.now() / 1000) + seconds;
  const body = Buffer.from(JSON.stringify({ use, instance, until } satisfies Ticket)).toString("base64url");
  return `${body}.${mark(secret, body).toString("base64url")}`;
}
export function readTicket(secret: string, text: string | null | undefined, use: Ticket["use"]): Ticket | undefined {
  const [body = "", proof = ""] = (text ?? "").replace(/^Bearer /i, "").split(".");
  const [given, right] = [Buffer.from(proof, "base64url"), mark(secret, body)];
  if (given.length !== right.length || !timingSafeEqual(given, right)) return;
  const ticket: Ticket = JSON.parse(Buffer.from(body, "base64url").toString());
  return ticket.use === use && ticket.until * 1000 > Date.now() ? ticket : undefined;
}
