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
  gitlab: z.object({ token, url: address("https://gitlab.com").describe("Only for a GitLab of your own.") }),
  bitbucket: z.object({
    email: text,
    token: token.describe("An API token that may read and change pipeline variables."),
  }),
  "azure-devops": z.object({
    organization: text,
    token: token.describe("A personal access token that may manage variable groups."),
  }),
  circleci: z.object({ token }),
  buildkite: z.object({ organization: text, token }),
  jenkins: z.object({ url: z.url(), user: text, token: token.describe("An API token of this user.") }),
  teamcity: z.object({ url: z.url(), token }),
  "travis-ci": z.object({ token }),
  "octopus-deploy": z.object({ url: z.url(), apiKey: token }),
  "terraform-cloud": z.object({
    token,
    url: address("https://app.terraform.io").describe("Only for Terraform Enterprise."),
  }),
  spacelift: z.object({
    account: z
      .string()
      .trim()
      .regex(/^[a-z0-9-]+$/i, "The first part of its address, such as acme in acme.app.spacelift.io."),
    keyId: text,
    keySecret: token,
  }),
  "trigger-dev": z.object({ token, url: address("https://api.trigger.dev") }),
  windmill: z.object({ token, workspace: text, url: address("https://app.windmill.dev") }),
  rundeck: z.object({ url: z.url(), token }),
  "laravel-forge": z.object({ organization: text, token }),
  checkly: z.object({ account: text, apiKey: token }),
  humanitec: z.object({ organization: text, token }),
  "hasura-cloud": z.object({ token: token.describe("A personal access token.") }),
  portainer: z.object({ url: z.url(), apiKey: token }),
  coolify: z.object({
    token: token.describe("It needs the rights to write and to read sensitive data."),
    url: address("https://app.coolify.io"),
  }),
  "cloud-66": z.object({ token }),
  azure: z.object({ tenantId: text, clientId: text, clientSecret: token }),
  "google-cloud": z.object({
    key: secret(z.string().min(1).max(20_000)).describe("The JSON key file of a service account."),
  }),
  "1password": z.object({ url: z.url().describe("The address of your 1Password Connect server."), token }),
  infisical: z.object({
    clientId: text,
    clientSecret: token.describe("Universal auth of a machine identity."),
    url: address("https://app.infisical.com"),
  }),
  databricks: z.object({
    url: z.url().describe("The address of the workspace."),
    clientId: text,
    clientSecret: token.describe("An OAuth secret of a service principal."),
  }),
  snowflake: z.object({
    account: z
      .string()
      .trim()
      .regex(/^[\w.-]+$/, "Such as acme-production."),
    token: token.describe("A programmatic access token."),
    role: main(text.optional()),
  }),
  oci: z.object({
    region: z.string().regex(/^[a-z]{2,3}(-[a-z]+)+-\d$/, "Such as eu-frankfurt-1."),
    tenancy: text,
    user: text,
    fingerprint: text,
    privateKey: secret(pem),
  }),
  ovh: z.object({
    region: z.string().regex(/^[a-z0-9-]+$/, "Such as eu-west-rbx."),
    okms: text.describe("The id of the KMS domain."),
    token: token.describe("A personal access token."),
  }),
  chef: z.object({
    url: z.url().describe("With the organisation: https://chef.example.com/organizations/acme"),
    user: text,
    privateKey: secret(pem),
    bagSecret: token.optional().describe("The shared secret that encrypts data bags."),
  }),
  daytona: z.object({ apiKey: token, url: address("https://app.daytona.io/api") }),
  devin: z.object({ organization: text, token }),
  ona: z.object({ token, url: address("https://app.gitpod.io/api") }),
  convex: z.object({
    url: z.url().describe("The address of the deployment, such as https://happy-otter-123.convex.cloud"),
    key: token.describe("A deploy key."),
  }),
  camunda: z.object({ clientId: text, clientSecret: token }),
  "keeper-password-manager": z.object({
    url: z.url().describe("Where Keeper Commander runs in service mode."),
    apiKey: token,
  }),
  zabbix: z.object({ url: z.url(), token }),
  doppler: z.object({ token: token.describe("A service account or personal token that may read the project.") }),
} satisfies Record<string, z.ZodType>;

export type ConnectionKind = keyof typeof connectionSettings;
export type ConnectionSettings<K extends ConnectionKind> = z.output<(typeof connectionSettings)[K]>;
export const connectionKinds = Object.keys(connectionSettings) as [ConnectionKind, ...ConnectionKind[]];
/** What each service calls itself. */
export const connectionTitles: Record<ConnectionKind, string> = {
  github: "GitHub",
  "github-app": "GitHub App",
  aws: "AWS",
  "hashicorp-vault": "HashiCorp Vault",
  vercel: "Vercel",
  netlify: "Netlify",
  render: "Render",
  railway: "Railway",
  flyio: "Fly.io",
  heroku: "Heroku",
  "digital-ocean": "DigitalOcean",
  cloudflare: "Cloudflare",
  northflank: "Northflank",
  qovery: "Qovery",
  supabase: "Supabase",
  gitlab: "GitLab",
  bitbucket: "Bitbucket",
  "azure-devops": "Azure DevOps",
  circleci: "CircleCI",
  buildkite: "Buildkite",
  jenkins: "Jenkins",
  teamcity: "TeamCity",
  "travis-ci": "Travis CI",
  "octopus-deploy": "Octopus Deploy",
  "terraform-cloud": "HCP Terraform",
  spacelift: "Spacelift",
  "trigger-dev": "Trigger.dev",
  windmill: "Windmill",
  rundeck: "Rundeck",
  "laravel-forge": "Laravel Forge",
  checkly: "Checkly",
  humanitec: "Humanitec",
  "hasura-cloud": "Hasura Cloud",
  portainer: "Portainer",
  coolify: "Coolify",
  "cloud-66": "Cloud 66",
  "1password": "1Password",
  infisical: "Infisical",
  databricks: "Databricks",
  snowflake: "Snowflake",
  azure: "Microsoft Azure",
  "google-cloud": "Google Cloud",
  oci: "Oracle Cloud",
  ovh: "OVHcloud",
  chef: "Chef",
  daytona: "Daytona",
  devin: "Devin",
  ona: "Ona",
  convex: "Convex",
  camunda: "Camunda",
  "keeper-password-manager": "Keeper",
  zabbix: "Zabbix",
  doppler: "Doppler",
};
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
