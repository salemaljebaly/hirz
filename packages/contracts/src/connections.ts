import { z } from "zod";
import { del, done, get, id, main, name, patch, pem, post, secret, when } from "./route";

const text = z.string().trim().min(1).max(500);
const token = secret(z.string().trim().min(1).max(5000));
const address = (usual: string) => z.url().default(usual);

/** What each service needs to let us in. */
export const connectionSettings = {
  github: z.object({
    token: token.describe("A fine-grained token that may read and write secrets of the repositories."),
    url: address("https://api.github.com").describe("Only for GitHub Enterprise Server: https://host/api/v3"),
  }),
  "github-app": z.object({
    appId: text,
    installationId: text,
    privateKey: secret(pem),
    url: address("https://api.github.com"),
  }),
  aws: z.object({
    accessKeyId: text,
    secretAccessKey: token,
    role: main(text.optional().describe("The ARN of a role to take on after signing in.")),
    externalId: text.optional(),
    region: main(
      z
        .string()
        .regex(/^[a-z]{2}(-[a-z]+)+-\d$/)
        .default("us-east-1"),
    ),
    endpoint: z.url().optional().describe("Only for a stand-in of AWS."),
  }),
  "hashicorp-vault": z.object({
    url: z.url(),
    token: token.optional().describe("A token, or a role id and a secret id."),
    roleId: text.optional(),
    secretId: token.optional(),
    namespace: text.optional(),
  }),
  vercel: z.object({
    token,
    team: main(text.optional()).describe("The id of the team. Empty means your own account."),
  }),
  netlify: z.object({ token }),
  render: z.object({ apiKey: token }),
  railway: z.object({ token }),
  flyio: z.object({ token }),
  heroku: z.object({ token }),
  "digital-ocean": z.object({ token }),
  cloudflare: z.object({ account: text, token }),
  northflank: z.object({ token }),
  qovery: z.object({ token }),
  supabase: z.object({ token }),
} satisfies Record<string, z.ZodType>;

export type ConnectionKind = keyof typeof connectionSettings;
export type ConnectionSettings<K extends ConnectionKind> = z.output<(typeof connectionSettings)[K]>;
export const connectionKinds = Object.keys(connectionSettings) as [ConnectionKind, ...ConnectionKind[]];
const kind = z.enum(connectionKinds);
const settings = z.record(z.string().max(60), z.unknown());
const projects = z
  .array(id)
  .max(500)
  .nullable()
  .describe("The projects that may use it. Every project may when it is null.");

export const ServiceConnection = z.object({
  id,
  kind,
  name: z.string(),
  settings,
  hasSecret: z.boolean(),
  projects,
  account: z.string().nullable().describe("Who the other service says we are."),
  checkedAt: when.nullable(),
  failingSince: when.nullable(),
  lastError: z.string().nullable(),
  uses: z.number().describe("How many syncs and other things need it."),
  createdAt: when,
});
export const connections = {
  list: get("/v1/connections", {
    summary: "Connections to other services",
    access: "connections.read",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(ServiceConnection) }),
  }),
  create: post("/v1/connections", {
    summary: "Connect a service. The credential is tried first and stored only when it works",
    access: "connections.manage",
    agent: "never",
    status: 201,
    body: z.object({ kind, name, settings: secret(settings), projects: projects.default(null) }),
    response: ServiceConnection,
  }),
  update: patch("/v1/connections/{connection}", {
    summary: "Change a connection. A new credential is tried first",
    access: "connections.manage",
    agent: "never",
    body: z.object({ name, settings: secret(settings), projects }).partial(),
    response: ServiceConnection,
  }),
  check: post("/v1/connections/{connection}/check", {
    summary: "Try the stored credential now",
    access: "connections.manage",
    agent: "write",
    response: ServiceConnection,
  }),
  delete: del("/v1/connections/{connection}", {
    summary: "Forget a connection. Refused while something uses it",
    access: "connections.manage",
    agent: "confirm",
    response: done,
  }),
  usable: get("/v1/projects/{project}/connections", {
    summary: "Connections that this project may use",
    access: "syncs.read",
    agent: "read",
    quiet: true,
    response: z.object({
      items: z.array(ServiceConnection.pick({ id: true, kind: true, name: true, account: true, failingSince: true })),
    }),
  }),
};
