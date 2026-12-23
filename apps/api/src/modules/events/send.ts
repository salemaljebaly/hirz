import { createHmac } from "node:crypto";
import type { Language, WebhookKind, WebhookSettings } from "@hirz/contracts";
import { ask, soon } from "@hirz/providers";
import { sql } from "drizzle-orm";
import type { Services } from "../../core/context";
import { Refusal } from "../../core/errors";
import { wordsFor } from "../../core/words";
import type { Shown } from "./read";

export type Signing = { key: string; old?: string; oldUntil?: string };
type Message = { event: Shown; language: Language; orgId: string; signing: Signing | undefined };
type Target<K extends WebhookKind> = (
  services: Services,
  settings: WebhookSettings<K>,
  about: Message,
) => Promise<void>;
const nothing = async () => undefined;
const prefix = "whsec_";

/** The scheme of standardwebhooks.com, so receivers can check it with a library they have. */
export function signature(signing: Signing, id: string, seconds: number, body: string) {
  const keys = [signing.key, ...(signing.old && Date.parse(signing.oldUntil!) > Date.now() ? [signing.old] : [])];
  return keys
    .map((key) => {
      const mac = createHmac("sha256", Buffer.from(key.slice(prefix.length), "base64"));
      return `v1,${mac.update(`${id}.${seconds}.${body}`).digest("base64")}`;
    })
    .join(" ");
}

/** One sentence, a list of names, and where to look. No value: the event has none. */
export function describe({ settings }: Pick<Services, "settings">, { event, language }: Message) {
  const { kind, project, by, data } = event;
  const about = data as Record<string, any>;
  const say = wordsFor(language);
  const changes: { name: string }[] = about.changes ?? [];
  const facts = Object.entries(about).filter(([, value]) => ["string", "number"].includes(typeof value));
  const sentence = say.events[kind]({
    ...Object.fromEntries(facts.map(([name, value]) => [name, String(value)])),
    who: about.requester ?? by.name,
    project: project.name,
    count: String(about.count ?? changes.length + (about.more ?? 0)),
    access: about.kind === "access" ? "yes" : "",
    signing: about.kind === "signing" ? about.key : "",
    certificate: about.kind === "certificate" ? "yes" : "",
    emergency: about.emergency ? "yes" : "",
  });
  const names = changes.slice(0, 20).map(({ name }) => name);
  if (changes.length + (about.more ?? 0) > names.length) names.push("…");
  const own = `/projects/${project.slug}`;
  const page = kind.startsWith("request.")
    ? `/requests/${project.slug}/${about.id}`
    : /^(leaks?|repository)\./.test(kind)
      ? `${own}/leaks`
      : /^(accounts?|session)\./.test(kind)
        ? `${own}/accounts`
        : own;
  return { title: sentence, names, link: settings.HIRZ_URL + page, look: say.look };
}
const plain = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const targets: { [K in WebhookKind]: Target<K> } = {
  http: async ({ send }, { url, headers }, { event, signing }) => {
    const body = JSON.stringify(event);
    const id = `${event.project.id}-${event.id}`;
    const seconds = Math.floor(Date.now() / 1000);
    const signed = {
      "webhook-id": id,
      "webhook-timestamp": String(seconds),
      "webhook-signature": signature(signing!, id, seconds, body),
    };
    const all = { ...headers, "content-type": "application/json", "user-agent": "hirz", ...signed };
    await ask("The address", () => send(url, { method: "POST", headers: all, body, signal: soon() }), nothing);
  },
  slack: async (services, { url }, message) => {
    const { title, names, link, look } = describe(services, message);
    // What people typed must not become a link or call a whole channel.
    const list = names.map((name) => `\`${plain(name).replaceAll("`", "'")}\``).join("  ");
    const section = (text: string) => ({ type: "section", text: { type: "mrkdwn", text } });
    const body = {
      text: plain(title),
      blocks: [
        { type: "section", text: { type: "plain_text", text: title.slice(0, 2900), emoji: false } },
        ...(list ? [section(list.slice(0, 2900))] : []),
        section(`<${link}|${look}>`),
      ],
    };
    const init = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
    await ask("Slack", () => services.send(url, { ...init, signal: soon() }), nothing);
  },
  teams: async (services, { url }, message) => {
    const { title, names, link, look } = describe(services, message);
    // Rich text blocks, because a plain one would read the names as Markdown.
    const block = (text: string, more = {}) => ({
      type: "RichTextBlock",
      inlines: [{ type: "TextRun", text, ...more }],
    });
    const card = {
      $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
      type: "AdaptiveCard",
      version: "1.4",
      ...(message.language === "ar" && { rtl: true }),
      body: [
        block(title, { weight: "Bolder" }),
        ...(names.length ? [block(names.join("  "), { fontType: "Monospace" })] : []),
      ],
      actions: [{ type: "Action.OpenUrl", title: look, url: link }],
    };
    const attachment = { contentType: "application/vnd.microsoft.card.adaptive", contentUrl: null, content: card };
    const body = JSON.stringify({ type: "message", attachments: [attachment] });
    const init = { method: "POST", headers: { "content-type": "application/json" }, body };
    await ask("Microsoft Teams", () => services.send(url, { ...init, signal: soon() }), nothing);
  },
  email: async (services, { to }, message) => {
    const { title, names, link } = describe(services, message);
    // Somebody who left the organisation gets nothing more, although the address is still in the list.
    const members = await membersAmong(services, message.orgId, to);
    const text = [names.join("\n"), link].filter(Boolean).join("\n\n");
    for (const address of members) await services.mail({ to: address, subject: title, text });
  },
};

export async function membersAmong({ system }: Pick<Services, "system">, orgId: string, addresses: string[]) {
  const { rows } = await system.execute<{ email: string }>(
    sql`select u.email from auth."user" u join members m on m.user_id = u.id::text
      where m.org_id = ${orgId} and m.suspended_at is null and u.email in ${addresses.map((a) => a.toLowerCase())}`,
  );
  return rows.map(({ email }) => email);
}
export function needMembers(addresses: string[], members: string[]) {
  const stranger = addresses.find((address) => !members.includes(address.toLowerCase()));
  if (stranger) throw new Refusal("invalid_request", `${stranger} is not a member of this organisation.`);
}
