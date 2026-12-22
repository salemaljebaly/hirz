import { z } from "zod";
import { del, done, file, get, id, main, name, page, paging, patch, pem, post, secret, when } from "./route";

export const AuditEvent = z.object({
  id,
  at: when,
  projectId: id.nullable(),
  actor: z.object({ kind: z.string(), id: z.string(), name: z.string() }),
  onBehalfOf: z.string().nullable(),
  action: z.string(),
  outcome: z.enum(["allowed", "refused", "failed", "unknown"]),
  target: z.string().nullable(),
  ip: z.string().nullable(),
  client: z.string().nullable(),
  requestId: z.string(),
  details: z.record(z.string(), z.unknown()),
});
const filter = {
  search: z
    .string()
    .trim()
    .min(3)
    .max(200)
    .optional()
    .describe("Words in the action, the name of who did it, the target, the address or the request id."),
  actor: z.string().max(100).optional(),
  action: z.string().max(100).optional().describe("One action, or a group of them such as `secrets.*`."),
  project: id.optional(),
  outcome: AuditEvent.shape.outcome.optional(),
  from: when.optional(),
  to: when.optional(),
};

const text = z.string().trim().min(1).max(500);
export const streamSettings = {
  http: z.object({
    url: z.url(),
    headers: main(
      secret(z.record(z.string().regex(/^[\w-]{1,100}$/), z.string().max(4000)))
        .default({})
        .describe("Such as Authorization."),
    ),
    format: z.enum(["lines", "list"]).default("lines").describe("One JSON object on each line, or one JSON list."),
  }),
  splunk: z.object({
    url: z.url().describe("The address of the HTTP Event Collector."),
    token: secret(text),
    index: text.optional(),
  }),
  datadog: z.object({
    site: main(
      z
        .enum(["datadoghq.com", "us3.datadoghq.com", "us5.datadoghq.com", "datadoghq.eu", "ap1.datadoghq.com"])
        .default("datadoghq.com"),
    ),
    apiKey: secret(text),
    service: text.default("hirz"),
  }),
  elastic: z.object({ url: z.url(), index: text.default("hirz-audit"), apiKey: secret(text) }),
  azure: z.object({
    endpoint: z.url().describe("The logs ingestion endpoint."),
    rule: text.describe("The immutable id of the data collection rule."),
    stream: text.describe("Such as Custom-Hirz_CL"),
    tenant: text,
    clientId: text,
    clientSecret: secret(text),
  }),
  syslog: z.object({
    host: z.string().regex(/^[\w.:-]{1,253}$/),
    port: main(z.number().int().min(1).max(65_535).default(6514)),
    tls: z.boolean().default(true),
    ca: pem.optional(),
  }),
} satisfies Record<string, z.ZodType>;
export type StreamKind = keyof typeof streamSettings;
export type StreamSettings<K extends StreamKind> = z.output<(typeof streamSettings)[K]>;
const kind = z.enum(Object.keys(streamSettings) as [StreamKind, ...StreamKind[]]);
const settings = z.record(z.string().max(60), z.unknown());

export const AuditStream = z.object({
  id,
  kind,
  name: z.string(),
  settings,
  hasSecret: z.boolean(),
  paused: z.boolean(),
  waiting: z.number().describe("Events that the other system did not confirm yet."),
  sentAt: when.nullable(),
  failingSince: when.nullable(),
  lastError: z.string().nullable(),
  createdAt: when,
});
export const audit = {
  list: get("/v1/audit", {
    quiet: true,
    summary: "Audit log, newest first",
    access: "audit.read",
    agent: "read",
    query: { ...paging, ...filter },
    response: page(AuditEvent),
  }),
  export: get("/v1/audit/export", {
    summary: "Download the audit log",
    access: "audit.read",
    agent: "never",
    query: { ...filter, format: z.enum(["csv", "jsonl"]).default("csv") },
    response: file,
  }),
  streams: get("/v1/audit/streams", {
    summary: "Systems that get a copy of the audit log",
    access: "audit.manage",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(AuditStream) }),
  }),
  createStream: post("/v1/audit/streams", {
    summary: "Send a copy of the audit log to another system from now on",
    access: "audit.manage",
    agent: "never",
    status: 201,
    body: z.object({ kind, name, settings: secret(settings) }),
    response: AuditStream,
  }),
  updateStream: patch("/v1/audit/streams/{stream}", {
    summary: "Change or pause a stream. While it is paused, events wait",
    access: "audit.manage",
    agent: "never",
    body: z.object({ name, settings: secret(settings), paused: z.boolean() }).partial(),
    response: AuditStream,
  }),
  testStream: post("/v1/audit/streams/{stream}/test", {
    summary: "Send one test event now",
    access: "audit.manage",
    agent: "confirm",
    response: done,
  }),
  deleteStream: del("/v1/audit/streams/{stream}", {
    summary: "Stop sending the audit log there. What still waits is not sent",
    access: "audit.manage",
    agent: "never",
    response: done,
  }),
};
