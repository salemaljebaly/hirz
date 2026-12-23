import { z } from "zod";
import type { ConnectionKind } from "./connections";
import { del, done, get, id, main, name, patch, picked, post, slug, when } from "./route";

const text = z.string().trim().min(1).max(500);
const pick = picked(text);
const list = z.array(text).max(100);
/**
 * Two accounts with the same rights take turns, so whoever still has the old
 * password goes on until the overlap is over. One account can only have one
 * password, and then there is a moment without one that works.
 */
const accounts = picked(z.array(text).min(1).max(2)).describe(
  "Two accounts with the same rights, one in each line. The one in use now comes first. They take turns, so nothing ever stops working. With only one there is a short gap.",
);
const turns = z.object({ accounts });

export type RotationFacts = {
  title: string;
  connection: ConnectionKind[];
  settings: z.ZodObject;
  /** What a rotation makes, and the names that the secrets get unless somebody chooses others. */
  fields: Record<string, string>;
  /** `turns`: two accounts take turns. `keys`: a new key is made beside the old one, and the old one is deleted later. */
  how: "turns" | "keys";
  /** One account can have two passwords at once, so it needs no other to take turns with. */
  beside?: boolean;
  /** The old one works for this many seconds longer than we say, because the service is slow to forget. */
  slow?: number;
};
const login = (prefix: string) => ({ username: `${prefix}_USER`, password: `${prefix}_PASSWORD` });

/** Every credential that can be changed on a schedule. */
export const rotationKinds = {
  "postgres-credentials": {
    title: "PostgreSQL user",
    connection: ["postgresql"],
    settings: turns,
    fields: login("POSTGRES"),
    how: "turns",
  },
  "mysql-credentials": {
    title: "MySQL user",
    connection: ["mysql"],
    settings: turns,
    fields: login("MYSQL"),
    how: "turns",
  },
  "mssql-credentials": {
    title: "SQL Server login",
    connection: ["mssql"],
    settings: turns,
    fields: login("MSSQL"),
    how: "turns",
  },
  "oracledb-credentials": {
    title: "Oracle Database user",
    connection: ["oracle"],
    settings: turns,
    fields: login("ORACLE"),
    how: "turns",
  },
  "clickhouse-credentials": {
    title: "ClickHouse user",
    connection: ["clickhouse"],
    settings: turns,
    fields: login("CLICKHOUSE"),
    how: "turns",
  },
  "mongodb-credentials": {
    title: "MongoDB user",
    connection: ["mongodb"],
    settings: turns.extend({ database: text.default("admin").describe("The database in which the users are.") }),
    fields: login("MONGODB"),
    how: "turns",
  },
  "redis-credentials": {
    title: "Redis user",
    connection: ["redis"],
    settings: z.object({
      accounts: picked(z.array(text).length(1)).describe("One user. It has both passwords until the overlap is over."),
    }),
    fields: login("REDIS"),
    how: "turns",
    beside: true,
  },
  "ldap-password": {
    title: "LDAP password",
    connection: ["ldap"],
    settings: z.object({
      type: main(z.enum(["openldap", "active-directory"]).default("openldap")),
      accounts: accounts.describe(
        "Two distinguished names, one in each line. They take turns. With only one there is a short gap. In Active Directory the name for signing in, such as app@corp.example.com, works too.",
      ),
    }),
    fields: { dn: "LDAP_DN", password: "LDAP_PASSWORD" },
    how: "turns",
  },
  "unix-linux-local-account": {
    title: "Linux and Unix account",
    connection: ["ssh"],
    settings: turns.extend({
      sudo: z.boolean().default(true).describe("Off when the connection signs in as root."),
    }),
    fields: login("SSH"),
    how: "turns",
  },
  "windows-local-account": {
    title: "Windows account",
    connection: ["winrm"],
    settings: turns,
    fields: login("WINDOWS"),
    how: "turns",
  },
  "hp-ilo-local-account": {
    title: "HPE iLO account",
    connection: ["hp-ilo"],
    settings: turns,
    fields: login("ILO"),
    how: "turns",
  },
  "auth0-client-secret": {
    title: "Auth0 client secret",
    connection: ["auth0"],
    settings: z.object({
      accounts: accounts.describe(
        "Client ids of two applications with the same settings. They take turns. With only one there is a short gap.",
      ),
    }),
    fields: { clientId: "AUTH0_CLIENT_ID", clientSecret: "AUTH0_CLIENT_SECRET" },
    how: "turns",
  },
  "aws-iam-user-secret": {
    title: "AWS access key",
    connection: ["aws"],
    settings: z.object({
      user: pick.describe("An IAM user. It may have two keys, so it should have at most one now."),
    }),
    fields: { accessKeyId: "AWS_ACCESS_KEY_ID", secretAccessKey: "AWS_SECRET_ACCESS_KEY" },
    how: "keys",
    slow: 10,
  },
  "azure-client-secret": {
    title: "Microsoft Entra client secret",
    connection: ["azure"],
    settings: z.object({ app: pick }),
    fields: { clientId: "AZURE_CLIENT_ID", clientSecret: "AZURE_CLIENT_SECRET" },
    how: "keys",
  },
  "gcp-service-account-key": {
    title: "Google Cloud service account key",
    connection: ["google-cloud"],
    settings: z.object({ account: pick.describe("The address of a service account.") }),
    fields: { key: "GOOGLE_CREDENTIALS" },
    how: "keys",
    slow: 60,
  },
  "cloudflare-api-token": {
    title: "Cloudflare API token",
    connection: ["cloudflare"],
    settings: z.object({
      like: pick.describe("A token of the account that exists. The new ones get the same rights."),
    }),
    fields: { token: "CLOUDFLARE_API_TOKEN" },
    how: "keys",
  },
  "cloudflare-r2-access-key": {
    title: "Cloudflare R2 access key",
    connection: ["cloudflare"],
    settings: z.object({
      buckets: main(picked(list.default([]))).describe("One in each line. Empty means every bucket."),
      rights: main(z.enum(["read", "write"]).default("read")),
      jurisdiction: z.enum(["default", "eu", "fedramp"]).default("default"),
    }),
    fields: { accessKeyId: "R2_ACCESS_KEY_ID", secretAccessKey: "R2_SECRET_ACCESS_KEY" },
    how: "keys",
  },
  "convex-access-key": {
    title: "Convex deploy key",
    connection: ["convex-team"],
    settings: z.object({
      deployment: text.describe("Such as happy-otter-123."),
      actions: list.default([]).describe("What it may do, such as deployment:deploy. Empty means everything."),
    }),
    fields: { key: "CONVEX_DEPLOY_KEY" },
    how: "keys",
  },
  "databricks-service-principal-secret": {
    title: "Databricks service principal secret",
    connection: ["databricks"],
    settings: z.object({ principal: pick }),
    fields: { clientId: "DATABRICKS_CLIENT_ID", clientSecret: "DATABRICKS_CLIENT_SECRET" },
    how: "keys",
  },
  "datadog-api-key": {
    title: "Datadog API key",
    connection: ["datadog"],
    settings: z.object({}),
    fields: { apiKey: "DD_API_KEY" },
    how: "keys",
  },
  "datadog-application-key-secret": {
    title: "Datadog application key",
    connection: ["datadog"],
    settings: z.object({
      account: pick.describe("The service account that the key belongs to."),
      scopes: main(list.default([])).describe(
        "Such as dashboards_read, one in each line. Empty means all of the account.",
      ),
    }),
    fields: { applicationKey: "DD_APP_KEY" },
    how: "keys",
  },
  "dbt-service-token": {
    title: "dbt service token",
    connection: ["dbt"],
    settings: z.object({
      permissions: z
        .array(text)
        .min(1)
        .max(50)
        .describe("One in each line, such as job_admin, or job_admin@1234 for one project."),
    }),
    fields: { token: "DBT_TOKEN" },
    how: "keys",
  },
  "fireworks-api-key": {
    title: "Fireworks AI key",
    connection: ["fireworks"],
    settings: z.object({ user: pick }),
    fields: { apiKey: "FIREWORKS_API_KEY" },
    how: "keys",
  },
  "gitlab-group-access-token": {
    title: "GitLab group access token",
    connection: ["gitlab"],
    settings: z.object({
      group: pick,
      scopes: z.array(text).min(1).max(30).default(["read_api"]),
      role: main(z.enum(["guest", "reporter", "developer", "maintainer", "owner"]).default("reporter")),
    }),
    fields: { token: "GITLAB_TOKEN" },
    how: "keys",
  },
  "gitlab-service-account-token": {
    title: "GitLab service account token",
    connection: ["gitlab"],
    settings: z.object({
      group: pick,
      account: pick,
      scopes: z.array(text).min(1).max(30).default(["read_api"]),
    }),
    fields: { token: "GITLAB_TOKEN" },
    how: "keys",
  },
  "litellm-api-key": {
    title: "LiteLLM key",
    connection: ["litellm"],
    settings: z.object({
      models: main(list.default([])).describe("One in each line. Empty means all of them."),
      team: text.optional(),
      budget: z.coerce.number().positive().max(1_000_000).optional().describe("The most it may spend, in US dollars."),
    }),
    fields: { apiKey: "LITELLM_API_KEY" },
    how: "keys",
  },
  "okta-client-secret": {
    title: "Okta client secret",
    connection: ["okta"],
    settings: z.object({ app: pick }),
    fields: { clientId: "OKTA_CLIENT_ID", clientSecret: "OKTA_CLIENT_SECRET" },
    how: "keys",
  },
  "openai-service-account": {
    title: "OpenAI key",
    connection: ["openai-admin"],
    settings: z.object({ project: pick }),
    fields: { apiKey: "OPENAI_API_KEY" },
    how: "keys",
  },
  "openrouter-api-key": {
    title: "OpenRouter key",
    connection: ["openrouter"],
    settings: z.object({
      limit: main(z.coerce.number().positive().max(100_000).optional()).describe(
        "The most it may spend, in US dollars.",
      ),
    }),
    fields: { apiKey: "OPENROUTER_API_KEY" },
    how: "keys",
  },
  "salesforce-oauth-credentials": {
    title: "Salesforce consumer secret",
    connection: ["salesforce"],
    settings: z.object({ app: pick.describe("Another app than the one that signs in here.") }),
    fields: { consumerKey: "SALESFORCE_CONSUMER_KEY", consumerSecret: "SALESFORCE_CONSUMER_SECRET" },
    how: "keys",
  },
  "snowflake-user-key-pair": {
    title: "Snowflake key pair",
    connection: ["snowflake"],
    settings: z.object({ user: pick }),
    fields: { user: "SNOWFLAKE_USER", privateKey: "SNOWFLAKE_PRIVATE_KEY" },
    how: "keys",
  },
  "stripe-api-key": {
    title: "Stripe key",
    connection: ["stripe"],
    settings: z.object({
      permissions: z.array(text).min(1).max(200).describe("One in each line, such as customer_write or charge_read."),
    }),
    fields: { apiKey: "STRIPE_API_KEY" },
    how: "keys",
  },
  "supabase-api-key": {
    title: "Supabase key",
    connection: ["supabase"],
    settings: z.object({
      project: pick,
      type: main(z.enum(["secret", "publishable"]).default("secret")),
    }),
    fields: { apiKey: "SUPABASE_KEY" },
    how: "keys",
  },
} satisfies Record<string, RotationFacts>;
export type RotationKind = keyof typeof rotationKinds;
export type RotationSettings<K extends RotationKind> = z.output<(typeof rotationKinds)[K]["settings"]>;
export const rotationKindNames = Object.keys(rotationKinds) as [RotationKind, ...RotationKind[]];

const kind = z.enum(rotationKindNames);
const settings = z.record(z.string().max(60), z.unknown());
const secretName = z.string().regex(/^[^\s/=:]{1,512}$/);
const names = z
  .record(z.string().max(60), secretName)
  .describe("Which secret gets which part of the credential. Parts that are left out get their usual names.");
const plan = {
  days: z.number().int().min(1).max(365).default(30).describe("How many days between two rotations."),
  at: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Such as 03:00.")
    .default("03:00")
    .describe("The time of day, in the time zone of the organisation."),
  overlap: z
    .number()
    .int()
    .min(0)
    .max(30 * 86_400)
    .default(86_400)
    .describe("How many seconds the old credential goes on working after the new one is there."),
};
export const rotationStates = ["asked", "new", "ready", "rotating", "overlap", "failing", "paused"] as const;
export type RotationState = (typeof rotationStates)[number];
export const Rotation = z.object({
  id,
  name: z.string(),
  kind,
  connection: z.object({ id, name: z.string() }),
  environment: slug,
  path: z.string(),
  settings,
  names: z.record(z.string(), z.string()),
  days: z.number(),
  at: z.string(),
  overlap: z.number(),
  state: z.enum(rotationStates),
  request: id.nullable().describe("The request that has to be approved before it begins, on a protected path."),
  problem: z.string().nullable(),
  /** One account can only have one password, so a rotation leaves a moment without one that works. */
  gap: z.boolean(),
  count: z.number().describe("How many times it was rotated."),
  rotatedAt: when.nullable(),
  oldEndsAt: when.nullable().describe("When the credential before this one stops working."),
  nextAt: when.nullable(),
  createdAt: when,
});
export const rotationSteps = ["making", "checking", "publishing", "retiring"] as const;
const RotationRun = z.object({
  id,
  at: when,
  by: z.string(),
  result: z.enum(["rotated", "failed", "retired"]),
  step: z.enum(rotationSteps).nullable().describe("Where it stopped."),
  problem: z.string().nullable(),
});
const base = "/v1/projects/{project}/rotations";
export const rotations = {
  list: get(base, {
    summary: "Rotations of a project",
    access: "rotations.read",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(Rotation) }),
  }),
  create: post(base, {
    summary:
      "Rotate a credential on a schedule. The first one is made at once, or once it is approved on a protected path",
    access: "rotations.manage",
    agent: "write",
    status: 201,
    body: z.object({
      name,
      kind,
      connection: id,
      environment: slug,
      path: z.string().max(1000).default("/"),
      settings,
      names: names.default({}),
      ...plan,
    }),
    response: Rotation,
  }),
  get: get(`${base}/{rotation}`, {
    summary: "One rotation",
    access: "rotations.read",
    agent: "read",
    quiet: true,
    response: Rotation,
  }),
  update: patch(`${base}/{rotation}`, {
    summary: "Change the schedule of a rotation, or pause it",
    access: "rotations.manage",
    agent: "write",
    body: z
      .object({
        name,
        connection: id,
        days: plan.days.unwrap(),
        at: plan.at.unwrap(),
        overlap: plan.overlap.unwrap(),
        paused: z.boolean(),
      })
      .partial(),
    response: Rotation,
  }),
  rotate: post(`${base}/{rotation}/rotate`, {
    summary: "Rotate now",
    access: "rotations.manage",
    agent: "confirm",
    body: z.object({
      cut: z
        .boolean()
        .default(false)
        .describe("End the old credential as soon as the new one is there. For one that has leaked."),
    }),
    response: Rotation,
  }),
  runs: get(`${base}/{rotation}/runs`, {
    summary: "The last rotations",
    access: "rotations.read",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(RotationRun) }),
  }),
  delete: del(`${base}/{rotation}`, {
    summary: "Stop a rotation. The secrets stay as they are and can be changed by hand again",
    access: "rotations.manage",
    agent: "confirm",
    response: done,
  }),
  choices: post("/v1/projects/{project}/connections/{connection}/rotation-choices", {
    summary: "What the other service has to choose from, for one field of a rotation",
    access: "rotations.manage",
    agent: "read",
    quiet: true,
    body: z.object({ kind, field: z.string().max(60), settings: settings.default({}) }),
    response: z.object({ items: z.array(z.object({ value: z.string(), label: z.string() })) }),
  }),
};
