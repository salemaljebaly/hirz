import { z } from "zod";
import { del, done, file, get, id, main, name, page, paging, patch, post, secret, slug, when } from "./route";

const names = z.object({
  name: z.string(),
  path: z.string(),
  change: z.enum(["created", "updated", "deleted", "moved"]),
  /** Where it was before it was moved or renamed. */
  from: z.object({ name: z.string(), path: z.string() }).optional(),
});
const sync = { id, name: z.string(), kind: z.string(), environment: slug, path: z.string() };
const environment = z.string().describe("Empty when it is about a certificate or about signing.");
const askedKey = z.string().nullable().describe("Only for signing: the key that somebody asks to sign with.");
const certificate = { id, name: z.string(), names: z.array(z.string()), version: z.number(), endsAt: when.nullable() };
const delivery = {
  ...{ id, name: z.string().describe("Of the certificate."), certificate: id, version: z.number() },
  ...{ kind: z.string(), to: z.string().describe("The name of the connection.") },
};
const repository = { id, name: z.string().describe("Of the repository.") };
/** Everything that is reported, with exactly what is said about it. What is not here is never sent, and no value is here. */
const account = { id, name: z.string(), kind: z.string(), environment: slug, path: z.string() };
const session = {
  id,
  name: z.string().describe("Of the account."),
  kind: z.string(),
  environment: slug,
  path: z.string(),
};
export const eventData = {
  "secrets.changed": z.object({
    environment: slug,
    commit: z.object({ id, number: z.number(), message: z.string() }),
    changes: z.array(names),
    more: z.number().describe("Changes that are not in the list, because it would be too long."),
  }),
  "secret.due": z.object({ environment: slug, path: z.string(), name: z.string() }),
  "request.opened": z.object({ id, kind: z.string(), environment, key: askedKey, requester: z.string() }),
  "request.closed": z.object({
    id,
    kind: z.string(),
    environment,
    key: askedKey,
    requester: z.string(),
    status: z.string(),
    emergency: z.boolean().describe("Somebody went on without an approval."),
  }),
  "sync.failed": z.object({ ...sync, state: z.string(), problem: z.string() }),
  "sync.recovered": z.object(sync),
  "lease.stuck": z.object({
    id,
    dynamic: z.string(),
    name: z.string().describe("What the credential is called at the other side, where it still works."),
    environment: slug,
    path: z.string(),
    problem: z.string(),
  }),
  "rotation.done": z.object({ ...sync, names: z.array(z.string()) }),
  "rotation.failed": z.object({ ...sync, step: z.string(), problem: z.string() }),
  "decoy.used": z.object({
    ...sync,
    at: when,
    address: z.string().nullable(),
    what: z.string().nullable().describe("What was tried with it."),
  }),
  "key.rotated": z.object({ id, name: z.string(), version: z.number() }),
  "key.removing": z.object({ id, name: z.string(), at: when.describe("When it is gone for good.") }),
  "certificate.issued": z.object(certificate),
  "certificate.renewed": z.object(certificate),
  "certificate.revoked": z.object({ ...certificate, reason: z.string() }),
  "certificate.failed": z.object({ ...certificate, problem: z.string() }),
  "certificate.delivered": z.object(delivery),
  "delivery.failed": z.object({ ...delivery, problem: z.string() }),
  "delivery.recovered": z.object(delivery),
  "certificate.ending": z.object({
    ...certificate,
    days: z.number().describe("How many are left. 0 when it is over."),
  }),
  "authority.ending": z.object({
    ...{ id, name: z.string(), version: z.number(), endsAt: when },
    days: z.number().describe("How many are left. 0 when it is over."),
  }),
  "certificates.found": z.object({
    search: z.object({ id, name: z.string() }),
    names: z.array(z.string()).describe("The first twenty."),
    count: z.number(),
  }),
  "leaks.found": z.object({
    ...repository,
    count: z.number(),
    leaks: z
      .array(
        z.object({ id, title: z.string(), path: z.string(), line: z.number(), commit: z.string(), author: z.string() }),
      )
      .describe("The first twenty."),
  }),
  "leak.closed": z.object({
    ...{ id, name: z.string().describe("Of the repository."), title: z.string(), path: z.string() },
    as: z.enum(["changed", "fine"]),
  }),
  "repository.failed": z.object({ ...repository, problem: z.string() }),
  "repository.recovered": z.object(repository),
  "session.started": z.object({ ...session, reason: z.string().nullable() }),
  "session.ended": z.object({
    ...session,
    why: z.string().describe("closed, stopped, time, idle, full, rights, changed or failed."),
    commands: z.number(),
    refused: z.number(),
  }),
  "session.refused": z.object({ ...session, command: z.string().describe("The first 200 characters.") }),
  "account.failed": z.object({ ...account, problem: z.string() }),
  "account.recovered": z.object(account),
  "account.unchanged": z.object({ ...account, session: id, problem: z.string() }),
  "accounts.found": z.object({
    ...{ id, name: z.string().describe("Of the search.") },
    names: z.array(z.string()).describe("The first twenty."),
    count: z.number(),
    strong: z.number().describe("How many of them can do more than others."),
  }),
  "webhook.test": z.object({ webhook: z.string() }),
} satisfies Record<string, z.ZodType>;
export type EventKind = keyof typeof eventData;
export type EventData<K extends EventKind> = z.output<(typeof eventData)[K]>;
export const eventKinds = Object.keys(eventData) as [EventKind, ...EventKind[]];
/** A test is sent to one webhook only, so nobody chooses it. */
export const chosenKinds = eventKinds.filter((kind) => kind !== "webhook.test") as [EventKind, ...EventKind[]];
const kinds = z.array(z.enum(chosenKinds)).max(50);

export const ProjectEvent = z.object({
  id: z.string().describe("Goes up by one with every event of the project."),
  kind: z.enum([...eventKinds, "events.lost"]),
  at: when,
  project: z.object({ id, slug: z.string(), name: z.string() }),
  by: z.object({ kind: z.string(), id: z.string(), name: z.string() }),
  data: z.record(z.string(), z.unknown()),
});

const text = z.string().trim().min(1).max(500);
export const webhookSettings = {
  http: z.object({
    url: z.url(),
    headers: main(
      secret(z.record(z.string().regex(/^[\w-]{1,100}$/), z.string().max(4000)))
        .default({})
        .describe("Such as Authorization."),
    ),
  }),
  slack: z.object({ url: secret(z.url().startsWith("https://")).describe("The address of an incoming webhook.") }),
  teams: z.object({
    url: secret(z.url().startsWith("https://")).describe("The address of a workflow that posts to a channel."),
  }),
  email: z.object({
    to: z.array(z.email()).min(1).max(20).describe("Members of the organisation."),
  }),
} satisfies Record<string, z.ZodType>;
export type WebhookKind = keyof typeof webhookSettings;
export type WebhookSettings<K extends WebhookKind> = z.output<(typeof webhookSettings)[K]>;
const kind = z.enum(Object.keys(webhookSettings) as [WebhookKind, ...WebhookKind[]]);
const settings = z.record(z.string().max(60), z.unknown());
export const languages = ["en", "ar"] as const;
export type Language = (typeof languages)[number];
const language = z.enum(languages);
const filter = {
  events: kinds.default([]).describe("Empty means every kind."),
  environments: z.array(text).max(50).default([]).describe("Empty means all. A * stands for anything."),
  path: z.string().max(1000).default("/**").describe("Only for this folder, such as /payments/**."),
};
export const Webhook = z.object({
  id,
  kind,
  name: z.string(),
  language,
  settings,
  hasSecret: z.boolean(),
  events: z.array(z.string()),
  environments: z.array(z.string()),
  path: z.string(),
  paused: z.boolean(),
  waiting: z.number().describe("Events since the last one that was sent."),
  sentAt: when.nullable(),
  failingSince: when.nullable(),
  nextTryAt: when.nullable(),
  lastError: z.string().nullable(),
  createdAt: when,
});
const signingKey = secret(z.string())
  .nullable()
  .describe("Shown once. The receiver checks with it that a message comes from here.");
const Try = z.object({
  id,
  event: z.string(),
  kind: z.string(),
  at: when,
  milliseconds: z.number(),
  error: z.string().nullable(),
});

const base = "/v1/projects/{project}/webhooks";
export const webhooks = {
  list: get(base, {
    summary: "Webhooks and channels that are told what happens in a project",
    access: "webhooks.manage",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(Webhook) }),
  }),
  create: post(base, {
    summary: "Tell another system about events from now on",
    access: "webhooks.manage",
    agent: "confirm",
    status: 201,
    body: z.object({ kind, name, language: language.default("en"), settings: secret(settings), ...filter }),
    response: Webhook.extend({ signingKey }),
  }),
  update: patch(`${base}/{webhook}`, {
    summary: "Change or pause a webhook. While it is paused, events wait",
    access: "webhooks.manage",
    agent: "confirm",
    body: z
      .object({
        name,
        language,
        settings: secret(settings),
        paused: z.boolean(),
        events: filter.events.unwrap(),
        environments: filter.environments.unwrap(),
        path: filter.path.unwrap(),
      })
      .partial(),
    response: Webhook,
  }),
  test: post(`${base}/{webhook}/test`, {
    summary: "Send one test event now",
    access: "webhooks.manage",
    agent: "write",
    response: done,
  }),
  renewKey: post(`${base}/{webhook}/renew-key`, {
    summary: "Make a new signing key. For a day messages carry both signatures",
    access: "webhooks.manage",
    agent: "never",
    response: z.object({ signingKey: secret(z.string()) }),
  }),
  replay: post(`${base}/{webhook}/replay`, {
    summary: "Send again everything after an event, or go on after one that is never taken",
    access: "webhooks.manage",
    agent: "confirm",
    body: z.object({ after: z.string().regex(/^\d{1,15}$/) }),
    response: Webhook,
  }),
  tries: get(`${base}/{webhook}/tries`, {
    summary: "The last tries, newest first",
    access: "webhooks.manage",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(Try) }),
  }),
  delete: del(`${base}/{webhook}`, {
    summary: "Delete a webhook. What still waits is not sent",
    access: "webhooks.manage",
    agent: "confirm",
    response: done,
  }),
};

const wanted = {
  kinds: z
    .string()
    .transform((list) => list.split(",").filter(Boolean))
    .pipe(kinds)
    .optional()
    .describe("Kinds of events, with commas between them."),
  environment: slug.optional(),
  path: z.string().max(1000).optional().describe("Only for this folder, such as /payments/**."),
};
export const events = {
  list: get("/v1/projects/{project}/events", {
    summary: "What happened in a project, oldest first. Kept for 14 days",
    access: "project.read",
    agent: "read",
    quiet: true,
    query: { ...paging, ...wanted, last: z.stringbool().default(false).describe("Only the newest ones.") },
    response: page(ProjectEvent),
  }),
  stream: get("/v1/projects/{project}/events/stream", {
    summary: "Events as they happen, as server-sent events. Send last-event-id to go on where you stopped",
    access: "project.read",
    agent: "never",
    quiet: true,
    query: { ...wanted, after: z.string().max(20).optional() },
    response: file,
  }),
};

export const noticeKinds = [
  "request-open",
  "request-closed",
  "request-glass",
  "reminder",
  "sync-failed",
  "connection-failing",
  "lease-stuck",
  "rotation-failed",
  "gateway-offline",
  "gateway-online",
  "decoy-used",
  "agent-asks",
  "certificate-ending",
  "delivery-failed",
  "leaks-found",
  "repository-failed",
  "account-failed",
  "account-unchanged",
  "accounts-found",
  "payment-failed",
  "plan-ended",
  "requests-over",
] as const;
export type NoticeKind = (typeof noticeKinds)[number];
const Notice = z.object({
  id,
  kind: z.enum(noticeKinds),
  data: z.record(z.string(), z.string()).describe("Names for the sentence, never a value."),
  page: z.string().describe("Where in the product it is about."),
  at: when,
  read: z.boolean(),
});
const NoticeSettings = z.object({
  withoutMail: z.array(z.enum(noticeKinds)).describe("Kinds that do not come by mail."),
});
export const notices = {
  list: get("/v1/notices", {
    summary: "What I was told, newest first",
    access: "signed-in",
    agent: "read",
    quiet: true,
    query: paging,
    response: page(Notice).extend({ unread: z.number() }),
  }),
  read: post("/v1/notices/read", {
    summary: "Mark notices as read, or all of them",
    access: "signed-in",
    agent: "never",
    quiet: true,
    body: z.object({ ids: z.array(id).max(200).optional() }),
    response: done,
  }),
  settings: get("/v1/notices/settings", {
    summary: "Which notices I get by mail",
    access: "signed-in",
    agent: "never",
    quiet: true,
    response: NoticeSettings,
  }),
  updateSettings: patch("/v1/notices/settings", {
    summary: "Choose which notices I get by mail",
    access: "signed-in",
    agent: "never",
    body: NoticeSettings,
    response: NoticeSettings,
  }),
};
