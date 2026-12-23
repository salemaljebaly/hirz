import { createHash } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { isIP, isIPv6 } from "node:net";
import { connect } from "node:tls";
import { nameProofIn } from "@hirz/certificates";
import type { NameProof } from "@hirz/db";
import type { Services } from "../../../core/context";
import { Refusal } from "../../../core/errors";
import { type Lookup, outsideAddresses, portOf, sendTo } from "../../../core/outside";
import { findTxt } from "../../sign-in/dns";

export const ways = ["http-01", "dns-01", "tls-alpn-01"] as const;
export type Way = (typeof ways)[number];
/** With a star only the zone itself can say yes, and an address has no zone. */
export const waysFor = (name: string): readonly Way[] => {
  if (name.startsWith("*.")) return ["dns-01"];
  return isIP(name) ? ["http-01", "tls-alpn-01"] : ways;
};

const pauses = [0, 1000, 3000];
const wait = 5000;
/** What did not fit, in words for whoever runs the client. What a server really answered is never told. */
class Unproven extends Error {}

const lookup =
  ({ settings }: Services): Lookup =>
  async (host) => {
    const resolver = new Resolver({ timeout: 3000, tries: 2 });
    resolver.setServers(settings.HIRZ_NAME_SERVERS);
    const found = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
    const all = found.flatMap((one) => (one.status === "fulfilled" ? one.value : []));
    if (!all.length) throw new Error("No address");
    return all;
  };
const addressOf = async (services: Services, host: string) => {
  const own = services.settings.HIRZ_NAME_SERVERS.length ? lookup(services) : undefined;
  return (await outsideAddresses(host, services.settings, own))[0]!;
};

async function overHttp(services: Services, name: string, token: string, expected: string) {
  let url = new URL(`http://${isIPv6(name) ? `[${name}]` : name}/.well-known/acme-challenge/${token}`);
  for (let hops = 0; hops < 6; hops++) {
    if (!["http:", "https:"].includes(url.protocol) || ![80, 443].includes(portOf(url)))
      throw new Unproven(`${name} sends us on to an address that is not at port 80 or 443.`);
    const host = await addressOf(services, url.hostname);
    const answer = await sendTo(
      new Request(url, { headers: { "user-agent": "hirz-acme" } }),
      { signal: AbortSignal.timeout(wait) },
      { host, port: portOf(url) },
      // The certificate is only on its way, so there can be none that is good.
      { tls: { rejectUnauthorized: false, serverName: url.hostname } },
    );
    const next = answer.status >= 300 && answer.status < 400 && answer.headers.get("location");
    if (next) {
      await answer.body?.cancel();
      url = new URL(next, url);
      continue;
    }
    if (answer.status !== 200) throw new Unproven(`${name} answered at port 80 with ${answer.status}.`);
    if ((await firstBytes(answer, 1024)).trimEnd() !== expected)
      throw new Unproven(`${name} answered at port 80 with something else than was expected.`);
    return;
  }
  throw new Unproven(`${name} sends us on again and again.`);
}
async function firstBytes(answer: Response, most: number) {
  let text = "";
  const decoder = new TextDecoder();
  for await (const part of answer.body ?? []) {
    text += decoder.decode(part, { stream: true });
    if (text.length > most) break;
  }
  return text.slice(0, most);
}
async function overDns(services: Services, name: string, expected: string) {
  const record = `_acme-challenge.${name.replace(/^\*\./, "")}`;
  const hash = createHash("sha256").update(expected).digest("base64url");
  const found = await findTxt(services, record);
  if (!found.length) throw new Unproven(`There is no TXT record at ${record}.`);
  if (!found.includes(hash)) throw new Unproven(`The TXT record at ${record} is another one.`);
}
/** How an address is written where only names can stand. */
const inName = (name: string) => {
  if (!isIP(name)) return name;
  if (!isIPv6(name)) return `${name.split(".").reverse().join(".")}.in-addr.arpa`;
  const [head = "", tail] = name.split("::");
  const [first, last] = [head, tail ?? ""].map((part) => part.split(":").filter(Boolean));
  const middle = Array<string>(8 - first!.length - last!.length).fill("0");
  const digits = [...first!, ...middle, ...last!].map((part) => part.padStart(4, "0")).join("");
  return `${[...digits].reverse().join(".")}.ip6.arpa`;
};
async function overTls(services: Services, name: string, expected: string) {
  const host = await addressOf(services, name);
  const shown = await new Promise<Uint8Array | undefined>((done, fail) => {
    const socket = connect({
      ...{ host, port: 443, servername: inName(name), ALPNProtocols: ["acme-tls/1"] },
      rejectUnauthorized: false,
    });
    socket.setTimeout(wait, () => socket.destroy(new Error("Too slow")));
    socket.once("secureConnect", () => {
      done(socket.alpnProtocol === "acme-tls/1" ? socket.getPeerCertificate().raw : undefined);
      socket.destroy();
    });
    socket.once("error", fail);
  });
  if (!shown) throw new Unproven(`${name} does not speak acme-tls/1 at port 443.`);
  const found = nameProofIn(shown);
  const hash = createHash("sha256").update(expected).digest();
  if (found?.names.join() !== name || !found.proof.equals(hash))
    throw new Unproven(`${name} showed another certificate at port 443 than was expected.`);
}

/** Tries a few times, because a server that has just started may need a moment. */
export async function prove(services: Services, proof: NameProof, way: Way, thumbprint: string): Promise<NameProof> {
  const { name, token } = proof;
  const expected = `${token}.${thumbprint}`;
  let problem = "";
  for (const pause of pauses) {
    await Bun.sleep(pause);
    try {
      if (way === "http-01") await overHttp(services, name, token, expected);
      else if (way === "dns-01") await overDns(services, name, expected);
      else await overTls(services, name, expected);
      return { ...proof, state: "valid", way, at: new Date().toISOString() };
    } catch (error) {
      if (error instanceof Unproven || error instanceof Refusal) problem = error.message;
      else problem = `${name} could not be reached at port ${way === "http-01" ? 80 : 443}.`;
      if (error instanceof Refusal && error.code === "not_allowed") break;
    }
  }
  return { ...proof, state: "invalid", way, at: new Date().toISOString(), problem };
}
