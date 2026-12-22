import { connect } from "node:net";
import { connect as connectSecurely } from "node:tls";
import type { StreamKind, StreamSettings } from "@hirz/contracts";
import { ask, ProviderError, renewing, soon } from "@hirz/providers";
import type { Services } from "../../core/context";
import { outsideAddresses } from "../../core/outside";
import type { Event } from "./events";

type Needs = Pick<Services, "send" | "settings">;
type Target<K extends StreamKind> = (needs: Needs, settings: StreamSettings<K>, events: Event[]) => Promise<void>;
const lines = (items: unknown[]) => items.map((item) => `${JSON.stringify(item)}\n`).join("");
const seconds = (event: Event) => Date.parse(event.at) / 1000;
const nothing = async () => undefined;
const slashless = (url: string) => url.replace(/\/+$/, "");
const post = (needs: Needs, url: string, headers: Record<string, string>, body: string) =>
  needs.send(url, { method: "POST", headers, body, signal: soon(30) });

const azureTokens = new Map<string, () => Promise<{ token: string; until: number }>>();
/** RFC 5424. Whatever could end a value early is marked, and a line break cannot start a second message. */
const escaped = (text: unknown) =>
  String(text ?? "")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: these are what is taken out
    .replace(/[\0-\x1f\x7f]/g, " ")
    .replace(/["\\\]]/g, "\\$&");
export const syslogLine = (event: Event) => {
  const priority = 13 * 8 + (event.outcome === "allowed" ? 6 : 4);
  const { actor, outcome, target, ip } = event;
  const values = { id: event.id, actor: actor.id, name: actor.name, outcome, target, ip };
  const data = Object.entries(values).map(([name, value]) => `${name}="${escaped(value)}"`);
  return `<${priority}>1 ${event.at} hirz hirz - ${event.action.slice(0, 32)} [event@32473 ${data.join(" ")}] ${JSON.stringify(event)}`;
};

/** How each system wants its events. Ending without an error means that it has them. */
export const targets: { [K in StreamKind]: Target<K> } = {
  http: async (needs, { url, headers, format }, events) => {
    const list = format === "list";
    const type = list ? "application/json" : "application/x-ndjson";
    const body = list ? JSON.stringify(events) : lines(events);
    await ask("The address", () => post(needs, url, { "content-type": type, ...headers }, body), nothing);
  },
  splunk: async (needs, { url, token, index }, events) => {
    const body = lines(
      events.map((event) => ({
        time: seconds(event),
        source: "hirz",
        sourcetype: "_json",
        ...(index && { index }),
        event,
      })),
    );
    const address = `${slashless(url)}/services/collector/event`;
    await ask("Splunk", () => post(needs, address, { authorization: `Splunk ${token}` }, body), nothing);
  },
  datadog: async (needs, { site, apiKey, service }, events) => {
    const body = JSON.stringify(
      events.map((event) => ({
        ddsource: "hirz",
        service,
        timestamp: Date.parse(event.at),
        status: event.outcome === "allowed" ? "info" : "warn",
        message: `${event.actor.name}: ${event.action} ${event.target ?? ""}`.trim(),
        event,
      })),
    );
    const headers = { "content-type": "application/json", "dd-api-key": apiKey };
    await ask("Datadog", () => post(needs, `https://http-intake.logs.${site}/api/v2/logs`, headers, body), nothing);
  },
  elastic: async (needs, { url, index, apiKey }, events) => {
    // The id makes a second try harmless: an event that is there already is refused with 409.
    const body = lines(
      events.flatMap((event) => [{ create: { _index: index, _id: event.id } }, { "@timestamp": event.at, ...event }]),
    );
    const headers = { "content-type": "application/x-ndjson", authorization: `ApiKey ${apiKey}` };
    type Answer = { items?: { create?: { status: number; error?: { type?: string } } }[] };
    const { items = [] } = await ask<Answer>("Elasticsearch", () =>
      post(needs, `${slashless(url)}/_bulk`, headers, body),
    );
    const wrong = items.find(({ create }) => create && create.status >= 300 && create.status !== 409)?.create;
    if (wrong)
      throw new ProviderError(
        "Elasticsearch",
        wrong.status,
        wrong.error?.type ?? String(wrong.status),
        "Elasticsearch did not take every event.",
      );
  },
  azure: async (needs, { endpoint, rule, stream, tenant, clientId, clientSecret }, events) => {
    const key = JSON.stringify([tenant, clientId, clientSecret]);
    if (azureTokens.size > 200) azureTokens.clear();
    if (!azureTokens.has(key))
      azureTokens.set(
        key,
        renewing(async () => {
          const form = {
            grant_type: "client_credentials",
            client_id: clientId,
            client_secret: clientSecret,
            scope: "https://monitor.azure.com/.default",
          };
          const url = `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`;
          const answer = await ask<{ access_token: string; expires_in: number }>("Azure", () =>
            needs.send(url, { method: "POST", body: new URLSearchParams(form), signal: soon() }),
          );
          return { token: answer.access_token, until: Date.now() + answer.expires_in * 1000 };
        }),
      );
    const { token } = await azureTokens.get(key)!();
    const url = `${slashless(endpoint)}/dataCollectionRules/${encodeURIComponent(rule)}/streams/${encodeURIComponent(stream)}?api-version=2023-01-01`;
    const body = JSON.stringify(events.map((event) => ({ TimeGenerated: event.at, ...event })));
    const headers = { "content-type": "application/json", authorization: `Bearer ${token}` };
    await ask("Azure", () => post(needs, url, headers, body), nothing);
  },
  syslog: async ({ settings }, { host, port, tls, ca }, events) => {
    const [address] = await outsideAddresses(host, settings);
    // Syslog has no answer. That the other side took the whole stream and closed it is all there is to know.
    const text = events.map(syslogLine).map((line) => `${Buffer.byteLength(line)} ${line}`);
    await new Promise<void>((done, fail) => {
      const failed = () => fail(new ProviderError("Syslog", 0, "unreachable", "The syslog server cannot be reached."));
      const at = { host: address!, port };
      const socket = tls ? connectSecurely({ ...at, servername: host, ...(ca && { ca }) }) : connect(at);
      socket.setTimeout(30_000, () => socket.destroy(new Error("late")));
      socket.once(tls ? "secureConnect" : "connect", () => socket.end(text.join("")));
      socket.once("error", failed);
      socket.once("close", (broken) => (broken ? failed() : done()));
      socket.resume();
    });
  },
};
