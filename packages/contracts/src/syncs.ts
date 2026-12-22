import { z } from "zod";
import type { ConnectionKind } from "./connections";
import { del, done, get, id, main, name, patch, picked, post, slug, when } from "./route";

const text = z.string().trim().min(1).max(500);
const pick = picked(text);

export type SyncFacts = {
  title: string;
  connection: ConnectionKind[];
  target: z.ZodObject;
  /** What the service shows of what it has: the values, when each was changed, or only the names. */
  shows: "values" | "times" | "names";
  /** Names that the service takes. */
  names: RegExp;
  /** The service turns names into capital letters. */
  capitals?: boolean;
  /** The service has no underscores, so they become dashes. */
  dashes?: boolean;
  /** One time of change counts for the whole place, so a change of one name looks like a change of all. */
  coarse?: boolean;
  /** Nothing can be deleted there. It stays the way it was last written. */
  stays?: boolean;
  /** The target asks for values that nobody can read any more, so only names can be compared. */
  hides?: (target: Record<string, unknown>) => boolean;
  /** The place has a fixed set of names: which secret goes under which one. Other secrets are left out. */
  takes?: (target: Record<string, unknown>) => Record<string, string>;
  noEmpty?: boolean;
  /** The most bytes in one value. */
  bytes?: number;
  /** The place holds what has nothing to do with the sync, such as every secret of a cloud account. */
  wide?: (target: Record<string, unknown>) => boolean;
};
const variable = /^[A-Za-z_][A-Za-z0-9_]*$/;
type Rule = [check: (target: Record<string, unknown>) => boolean, says: { path: string[]; message: string }];
const exactlyOne = (...fields: [string, ...string[]]): Rule => [
  (target) => fields.filter((field) => target[field]).length === 1,
  { path: [fields[0]], message: `Fill in one of these: ${fields.join(", ")}.` },
];
const hidden = z
  .boolean()
  .default(true)
  .describe("Nobody can read the values there any more. Changes by hand are then not noticed.");
const region = main(
  z
    .string()
    .regex(/^[a-z]{2}(-[a-z]+)+-\d$/, "Such as eu-central-1.")
    .optional(),
);
const deploy = z.boolean().default(false).describe("Bring the new values into the running application at once.");

/** Every service that secrets can be sent to, and what it can and cannot do. */
export const syncKinds = {
  github: {
    title: "GitHub",
    connection: ["github", "github-app"],
    target: z.object({
      owner: pick,
      repository: main(picked(text.optional()).describe("Empty means the secrets of the whole organisation.")),
      environment: picked(text.optional()).describe("An environment of the repository."),
      visibility: z
        .enum(["all", "private"])
        .default("private")
        .describe("Which repositories see the secrets of an organisation."),
    }),
    shows: "times",
    names: /^(?!GITHUB_)[A-Z_][A-Z0-9_]*$/i,
    capitals: true,
    noEmpty: false,
    bytes: 48 * 1024,
  },
  "aws-secrets-manager": {
    title: "AWS Secrets Manager",
    connection: ["aws"],
    target: z.object({
      region,
      secret: main(
        text.optional().describe("One secret that holds everything as JSON. Empty means one secret for each name."),
      ),
      key: text.optional().describe("The KMS key that encrypts them."),
    }),
    shows: "values",
    names: /^[\w/+=.@-]{1,512}$/,
    noEmpty: true,
    bytes: 65_536,
    wide: ({ secret }) => !secret,
  },
  "hashicorp-vault": {
    title: "HashiCorp Vault",
    connection: ["hashicorp-vault"],
    target: z.object({
      mount: picked(text.default("secret")).describe("A key-value engine, version 2."),
      path: text.describe("The secret that holds everything, such as apps/shop."),
    }),
    shows: "values",
    names: /^[^\s]{1,512}$/,
  },
  vercel: {
    title: "Vercel",
    connection: ["vercel"],
    target: z.object({
      project: pick,
      environment: picked(text.default("production")).describe(
        "production, preview, development, or the id of your own.",
      ),
      branch: text.optional().describe("Only for one Git branch of the preview environment."),
    }),
    shows: "times",
    names: variable,
    bytes: 65_536,
  },
  netlify: {
    title: "Netlify",
    connection: ["netlify"],
    target: z.object({
      account: pick,
      site: main(picked(text.optional())).describe("Empty means every site of the team."),
      context: main(z.enum(["production", "deploy-preview", "branch-deploy", "dev", "all"]).default("production")),
      readable: z.boolean().default(false).describe("Members of the team can read the values at Netlify."),
    }),
    shows: "times",
    names: variable,
  },
  render: {
    title: "Render",
    connection: ["render"],
    target: z
      .object({
        service: main(picked(text.optional())),
        group: main(picked(text.optional())).describe("An environment group, instead of a service."),
        deploy,
      })
      .refine(({ service, group }) => !service !== !group, {
        path: ["service"],
        message: "Choose a service or an environment group.",
      }),
    shows: "values",
    names: variable,
  },
  railway: {
    title: "Railway",
    connection: ["railway"],
    target: z.object({
      project: pick,
      environment: pick,
      service: main(picked(text.optional())).describe("Empty means the shared variables of the environment."),
      deploy,
    }),
    shows: "values",
    names: /^(?!RAILWAY_)[^\s=]{1,256}$/,
  },
  flyio: {
    title: "Fly.io",
    connection: ["flyio"],
    target: z.object({ app: pick }),
    shows: "times",
    names: variable,
  },
  heroku: {
    title: "Heroku",
    connection: ["heroku"],
    target: z.object({ app: pick }),
    shows: "values",
    names: variable,
  },
  "digital-ocean-app-platform": {
    title: "DigitalOcean App Platform",
    connection: ["digital-ocean"],
    target: z.object({
      app: pick,
      component: main(picked(text.optional())).describe("Empty means every component of the app."),
    }),
    shows: "times",
    names: variable,
  },
  "cloudflare-workers": {
    title: "Cloudflare Workers",
    connection: ["cloudflare"],
    target: z.object({ script: pick }),
    shows: "names",
    names: variable,
    bytes: 5120,
  },
  "cloudflare-pages": {
    title: "Cloudflare Pages",
    connection: ["cloudflare"],
    target: z.object({ project: pick, environment: main(z.enum(["production", "preview"]).default("production")) }),
    shows: "names",
    names: variable,
    bytes: 5120,
  },
  "cloudflare-secrets-store": {
    title: "Cloudflare Secrets Store",
    connection: ["cloudflare"],
    target: z.object({ store: pick }),
    shows: "times",
    names: /^[A-Za-z0-9_-]{1,255}$/,
    noEmpty: true,
    bytes: 65_536,
  },
  northflank: {
    title: "Northflank",
    connection: ["northflank"],
    target: z.object({ project: pick, group: pick.describe("A secret group of the project.") }),
    shows: "values",
    names: /^[A-Za-z0-9_./-]+$/,
  },
  qovery: {
    title: "Qovery",
    connection: ["qovery"],
    target: z.object({
      scope: main(z.enum(["PROJECT", "ENVIRONMENT", "APPLICATION", "CONTAINER", "JOB", "HELM"]).default("ENVIRONMENT")),
      parent: pick,
    }),
    shows: "times",
    names: variable,
  },
  supabase: {
    title: "Supabase",
    connection: ["supabase"],
    target: z.object({ project: pick }),
    shows: "times",
    names: /^(?!SUPABASE_)[A-Za-z_][A-Za-z0-9_]{0,255}$/,
    bytes: 24_576,
  },
  "aws-parameter-store": {
    title: "AWS Parameter Store",
    connection: ["aws"],
    target: z.object({
      region,
      path: z
        .string()
        .regex(/^(\/[\w.-]+)+$/, "Such as /shop/production.")
        .describe("Every secret becomes a parameter below this path."),
      key: text.optional().describe("The KMS key that encrypts them."),
    }),
    shows: "values",
    names: /^[\w.-]+$/,
    noEmpty: true,
    bytes: 8192,
  },
  gitlab: {
    title: "GitLab",
    connection: ["gitlab"],
    target: z
      .object({
        project: main(picked(text.optional())),
        group: main(picked(text.optional())).describe("A group, instead of a project."),
        environment: main(text.default("*")).describe("An environment, or * for all of them."),
        masked: z.boolean().default(true).describe("Hide the values in job logs. GitLab cannot hide every value."),
        protected: z.boolean().default(false).describe("Only for protected branches and tags."),
      })
      .refine(...exactlyOne("project", "group")),
    shows: "values",
    names: /^\w{1,255}$/,
    bytes: 10_000,
  },
  bitbucket: {
    title: "Bitbucket",
    connection: ["bitbucket"],
    target: z.object({
      workspace: pick,
      repository: main(picked(text.optional())).describe("Empty means the whole workspace."),
      environment: picked(text.optional()).describe("A deployment environment of the repository."),
    }),
    shows: "names",
    names: variable,
    noEmpty: true,
  },
  "azure-devops": {
    title: "Azure DevOps",
    connection: ["azure-devops"],
    target: z.object({ project: pick, group: pick.describe("A variable group.") }),
    shows: "times",
    coarse: true,
    names: /^[\w. -]{1,450}$/,
  },
  circleci: {
    title: "CircleCI",
    connection: ["circleci"],
    target: z
      .object({
        project: main(text.optional()).describe("Such as gh/acme/shop."),
        context: main(text.optional()).describe("The id of a context, instead of a project."),
      })
      .refine(...exactlyOne("project", "context")),
    shows: "times",
    names: /^[A-Za-z_]\w{0,299}$/,
    noEmpty: true,
    bytes: 32_768,
  },
  buildkite: {
    title: "Buildkite",
    connection: ["buildkite"],
    target: z.object({ cluster: pick }),
    shows: "times",
    names: /^(?!buildkite|bk)[A-Za-z]\w{0,254}$/i,
    noEmpty: true,
    bytes: 8192,
  },
  jenkins: {
    title: "Jenkins",
    connection: ["jenkins"],
    target: z.object({
      folder: main(text.optional()).describe("Such as teams/shop. Empty means the whole server."),
      domain: text.default("_").describe("A domain of credentials."),
    }),
    shows: "names",
    names: /^[\w.-]{1,255}$/,
  },
  teamcity: {
    title: "TeamCity",
    connection: ["teamcity"],
    target: z
      .object({
        project: main(picked(text.optional())),
        build: main(picked(text.optional())).describe("A build configuration, instead of a project."),
      })
      .refine(...exactlyOne("project", "build")),
    shows: "names",
    names: /^[A-Za-z][\w.-]*$/,
  },
  "travis-ci": {
    title: "Travis CI",
    connection: ["travis-ci"],
    target: z.object({ repository: pick, branch: text.optional().describe("Only for one branch.") }),
    shows: "names",
    names: variable,
  },
  "octopus-deploy": {
    title: "Octopus Deploy",
    connection: ["octopus-deploy"],
    target: z.object({
      space: pick,
      project: pick,
      environment: main(picked(text.optional())).describe("Empty means every environment."),
    }),
    shows: "times",
    coarse: true,
    names: /^[^\s#{}][^#{}]*$/,
  },
  "terraform-cloud": {
    title: "HCP Terraform",
    connection: ["terraform-cloud"],
    target: z
      .object({
        workspace: main(text.optional()).describe("The id of a workspace, such as ws-abc."),
        variableSet: main(text.optional()).describe("The id of a variable set, instead of a workspace."),
        category: main(z.enum(["env", "terraform"]).default("env")),
      })
      .refine(...exactlyOne("workspace", "variableSet")),
    shows: "times",
    names: /^[A-Za-z_][\w-]*$/,
  },
  spacelift: {
    title: "Spacelift",
    connection: ["spacelift"],
    target: z
      .object({
        stack: main(picked(text.optional())),
        context: main(picked(text.optional())).describe("A context, instead of a stack."),
      })
      .refine(...exactlyOne("stack", "context")),
    shows: "times",
    names: variable,
  },
  "trigger-dev": {
    title: "Trigger.dev",
    connection: ["trigger-dev"],
    target: z.object({
      project: text.describe("The reference of the project, such as proj_abc."),
      environment: z.enum(["dev", "staging", "preview", "prod"]).default("prod"),
      hidden,
    }),
    shows: "values",
    hides: ({ hidden }) => !!hidden,
    names: /^(?!TRIGGER_)[A-Za-z_]\w*$/,
  },
  windmill: {
    title: "Windmill",
    connection: ["windmill"],
    target: z.object({
      folder: text.regex(/^[fu]\/[\w-]+(\/[\w-]+)*$/, "Such as f/shop.").describe("Where the variables are kept."),
    }),
    shows: "values",
    names: /^[\w-]+$/,
    bytes: 10_000,
  },
  rundeck: {
    title: "Rundeck",
    connection: ["rundeck"],
    target: z.object({ path: text.describe("A folder of the key storage, such as project/shop.") }),
    shows: "times",
    names: /^[\w.@-]+$/,
    noEmpty: true,
  },
  "laravel-forge": {
    title: "Laravel Forge",
    connection: ["laravel-forge"],
    target: z.object({ server: pick, site: pick }),
    shows: "values",
    names: variable,
  },
  checkly: {
    title: "Checkly",
    connection: ["checkly"],
    target: z.object({ hidden }),
    shows: "values",
    hides: ({ hidden }) => !!hidden,
    names: variable,
    wide: () => true,
  },
  humanitec: {
    title: "Humanitec",
    connection: ["humanitec"],
    target: z.object({
      app: pick,
      environment: main(picked(text.optional())).describe("Empty means every environment of the app."),
    }),
    shows: "times",
    names: /^[\w.-]+$/,
  },
  "hasura-cloud": {
    title: "Hasura Cloud",
    connection: ["hasura-cloud"],
    target: z.object({ project: pick.describe("The id of the tenant behind the project.") }),
    shows: "values",
    names: variable,
    wide: () => true,
  },
  portainer: {
    title: "Portainer",
    connection: ["portainer"],
    target: z.object({ stack: pick }),
    shows: "values",
    names: variable,
  },
  coolify: {
    title: "Coolify",
    connection: ["coolify"],
    target: z.object({
      type: main(z.enum(["applications", "services", "databases"]).default("applications")),
      resource: pick,
      deployment: main(z.enum(["production", "preview"]).default("production")),
    }),
    shows: "values",
    names: variable,
  },
  "cloud-66": {
    title: "Cloud 66",
    connection: ["cloud-66"],
    target: z.object({ stack: pick }),
    shows: "values",
    names: variable,
    noEmpty: true,
  },
  "azure-key-vault": {
    title: "Azure Key Vault",
    connection: ["azure"],
    target: z.object({
      vault: text.regex(
        /^([a-zA-Z0-9-]{3,24}|https:\/\/[a-zA-Z0-9-]{3,24}\.vault\.(azure\.net|azure\.cn|usgovcloudapi\.net)\/?)$/,
        "The name of the vault.",
      ),
    }),
    shows: "values",
    dashes: true,
    names: /^[A-Za-z0-9-]{1,127}$/,
    bytes: 25_000,
    wide: () => true,
  },
  "azure-app-configuration": {
    title: "Azure App Configuration",
    connection: ["azure"],
    target: z.object({
      store: text.regex(/^[a-zA-Z0-9-]{5,50}$/, "The name of the store."),
      label: main(text.optional()).describe("Empty means no label."),
    }),
    shows: "values",
    names: /^(?!\.{1,2}$)[^%\s]+$/,
    bytes: 9000,
    wide: () => true,
  },
  "azure-entra-id-scim": {
    title: "Microsoft Entra ID provisioning",
    connection: ["azure"],
    target: z.object({
      application: pick.describe("The enterprise application that Entra ID provisions people to."),
      token: main(z.string().default("SCIM_TOKEN")).describe("The secret that holds the token of the SCIM server."),
      address: main(z.string().optional()).describe("The secret that holds the address of the SCIM server."),
    }),
    shows: "names",
    stays: true,
    takes: ({ token, address }) => ({
      [token as string]: "SecretToken",
      ...(!!address && { [address as string]: "BaseAddress" }),
    }),
    names: /^(SecretToken|BaseAddress)$/,
    noEmpty: true,
  },
  "gcp-secret-manager": {
    title: "Google Cloud Secret Manager",
    connection: ["google-cloud"],
    target: z.object({
      project: pick,
      location: main(text.optional()).describe("Keep the values in this region only, such as europe-west3."),
    }),
    shows: "values",
    names: /^[\w-]{1,255}$/,
    noEmpty: true,
    bytes: 65_536,
    wide: () => true,
  },
  "1password": {
    title: "1Password",
    connection: ["1password"],
    target: z.object({ vault: pick }),
    shows: "values",
    names: /^\S.*$/,
  },
  infisical: {
    title: "Infisical",
    connection: ["infisical"],
    target: z.object({
      project: pick,
      environment: main(text.default("prod")),
      path: main(z.string().startsWith("/").default("/")),
    }),
    shows: "values",
    names: /^[^\s:/]+$/,
  },
  databricks: {
    title: "Databricks",
    connection: ["databricks"],
    target: z.object({ scope: pick }),
    shows: "times",
    names: /^[\w.@-]{1,128}$/,
    bytes: 128 * 1024,
  },
  snowflake: {
    title: "Snowflake",
    connection: ["snowflake"],
    target: z.object({ database: pick, schema: pick }),
    shows: "names",
    capitals: true,
    names: /^[A-Z_][A-Z0-9_$]{0,254}$/,
    bytes: 200_000,
  },
  "oci-vault": {
    title: "OCI Vault",
    connection: ["oci"],
    target: z.object({
      compartment: text.describe("The OCID of the compartment."),
      vault: text.describe("The OCID of the vault."),
      key: text.describe("The OCID of the key that encrypts them."),
    }),
    shows: "values",
    names: /^[\w.-]{1,255}$/,
    noEmpty: true,
    bytes: 25_000,
  },
  ovh: {
    title: "OVHcloud",
    connection: ["ovh"],
    target: z.object({
      path: text
        .regex(/^[\w.-]+(\/[\w.-]+)*$/, "Such as shop/production.")
        .describe("One secret that holds everything."),
    }),
    shows: "values",
    names: /^[^\s]{1,255}$/,
  },
  chef: {
    title: "Chef",
    connection: ["chef"],
    target: z.object({
      bag: pick.describe("A data bag."),
      item: text.regex(/^[\w.:-]+$/).describe("The item that holds everything."),
      encrypted: z.boolean().default(false).describe("Only nodes with the shared secret can read the values."),
    }),
    shows: "values",
    names: /^(?!id$|chef_type$|data_bag$)\S+$/,
  },
  daytona: {
    title: "Daytona",
    connection: ["daytona"],
    target: z.object({}),
    shows: "times",
    names: /^[A-Za-z_][\w-]*$/,
    noEmpty: true,
    wide: () => true,
  },
  devin: {
    title: "Devin",
    connection: ["devin"],
    target: z.object({}),
    shows: "times",
    names: variable,
    noEmpty: true,
    wide: () => true,
  },
  ona: {
    title: "Ona",
    connection: ["ona"],
    target: z.object({ project: pick }),
    shows: "times",
    names: variable,
    noEmpty: true,
    bytes: 4096,
  },
  convex: {
    title: "Convex",
    connection: ["convex"],
    target: z.object({}),
    shows: "values",
    names: /^(?!CONVEX_)[A-Za-z][A-Za-z0-9_]{0,39}$/,
    bytes: 8192,
  },
  camunda: {
    title: "Camunda",
    connection: ["camunda"],
    target: z.object({ cluster: pick }),
    shows: "values",
    names: /^[\w-]+$/,
    noEmpty: true,
  },
  "keeper-password-manager": {
    title: "Keeper",
    connection: ["keeper-password-manager"],
    target: z.object({ folder: text.describe("The UID of a shared folder.") }),
    shows: "values",
    names: /^[^\s"'\\]+$/,
    noEmpty: true,
  },
  zabbix: {
    title: "Zabbix",
    connection: ["zabbix"],
    target: z.object({
      host: main(picked(text.optional())).describe("Empty means global macros."),
      hidden,
    }),
    shows: "values",
    hides: ({ hidden }) => !!hidden,
    capitals: true,
    names: /^[A-Z0-9_.]{1,250}$/,
    bytes: 2048,
    wide: ({ host }) => !host,
  },
} satisfies Record<string, SyncFacts>;

export type SyncKind = keyof typeof syncKinds;
export type SyncTarget<K extends SyncKind> = z.output<(typeof syncKinds)[K]["target"]>;
export const syncKindNames = Object.keys(syncKinds) as [SyncKind, ...SyncKind[]];
/** What a service shows of this target. */
export const showsOf = (facts: SyncFacts, target: Record<string, unknown>): SyncFacts["shows"] =>
  facts.hides?.(target) ? "names" : facts.shows;
const kind = z.enum(syncKindNames);
const target = z.record(z.string().max(60), z.unknown());

export const syncStates = [
  "new",
  "waiting",
  "running",
  "in-step",
  "changed-there",
  "asks",
  "limited",
  "refused",
  "unknown",
  "down",
  "blocked",
] as const;
const options = {
  prefix: z.string().max(100).regex(/^\S*$/).default("").describe("Put in front of every name over there."),
  suffix: z.string().max(100).regex(/^\S*$/).default(""),
  deletes: z
    .enum(["ours", "all", "never"])
    .default("ours")
    .describe("What is deleted there: what this sync made, everything that is not here, or nothing."),
  repair: z.boolean().default(true).describe("Put back what somebody changed by hand over there."),
  auto: z.boolean().default(true).describe("Run by itself after every change."),
};
export const PlannedChange = z.object({
  key: z.string(),
  change: z.enum(["create", "update", "delete", "same", "foreign"]),
  reason: z
    .enum([
      "new",
      "changed-here",
      "changed-there",
      "missing-there",
      "different-there",
      "gone-here",
      "not-ours",
      "cannot-tell",
      "as-asked",
    ])
    .describe("Why. `cannot-tell` means that the service does not show enough to compare."),
});
export const SyncPlan = z.object({
  id: z.string().describe("Send it back to start: exactly this plan is carried out, or nothing."),
  changes: z.array(PlannedChange),
  counts: z.object({
    create: z.number(),
    update: z.number(),
    delete: z.number(),
    same: z.number(),
    foreign: z.number(),
  }),
  shows: z.enum(["values", "times", "names"]),
});
export const Sync = z.object({
  id,
  name: z.string(),
  kind,
  connection: z.object({ id, name: z.string() }),
  environment: slug,
  path: z.string(),
  target,
  options: z.object(options),
  state: z.enum(syncStates),
  problem: z.string().nullable(),
  keys: z.array(z.string()).describe("The names that the problem is about, or that were changed over there."),
  paused: z.boolean(),
  removing: z.boolean().describe("What it wrote is being deleted, and then the sync itself."),
  items: z.number().describe("How many secrets it keeps in step."),
  shows: z.enum(["values", "times", "names"]),
  checkedAt: when.nullable(),
  syncedAt: when.nullable(),
  nextTryAt: when.nullable(),
  createdAt: when,
});
const SyncRun = z.object({
  id,
  at: when,
  seconds: z.number(),
  state: z.enum(syncStates),
  problem: z.string().nullable(),
  created: z.array(z.string()),
  updated: z.array(z.string()),
  deleted: z.array(z.string()),
  repaired: z.array(z.string()).describe("Changed by hand over there, and put back."),
});

const base = "/v1/projects/{project}/syncs";
export const syncs = {
  list: get(base, {
    summary: "Syncs of a project",
    access: "syncs.read",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(Sync) }),
  }),
  create: post(base, {
    summary: "Prepare a sync. Nothing is sent before its plan is accepted",
    access: "syncs.manage",
    agent: "write",
    status: 201,
    body: z.object({
      name,
      kind,
      connection: id,
      environment: slug,
      path: z.string().max(1000).default("/"),
      target,
      ...options,
    }),
    response: Sync,
  }),
  get: get(`${base}/{sync}`, {
    summary: "One sync",
    access: "syncs.read",
    agent: "read",
    quiet: true,
    response: Sync,
  }),
  update: patch(`${base}/{sync}`, {
    summary: "Change or pause a sync. A new target needs a new go-ahead",
    access: "syncs.manage",
    agent: "write",
    body: z
      .object({
        name,
        connection: id,
        target,
        paused: z.boolean(),
        prefix: options.prefix.unwrap(),
        suffix: options.suffix.unwrap(),
        deletes: options.deletes.unwrap(),
        repair: options.repair.unwrap(),
        auto: options.auto.unwrap(),
      })
      .partial(),
    response: Sync,
  }),
  plan: post(`${base}/{sync}/plan`, {
    summary: "What the next run would do. Nothing is changed",
    access: "syncs.manage",
    agent: "read",
    response: SyncPlan,
  }),
  start: post(`${base}/{sync}/start`, {
    summary: "Accept a plan and carry it out. From then on the sync runs by itself",
    access: "syncs.manage",
    agent: "confirm",
    body: z.object({ plan: z.string().max(100) }),
    response: Sync,
  }),
  run: post(`${base}/{sync}/run`, {
    summary: "Run a sync now",
    access: "syncs.manage",
    agent: "write",
    body: z.object({
      everything: z.boolean().default(false).describe("Write every secret again, also those that look the same."),
    }),
    response: Sync,
  }),
  runs: get(`${base}/{sync}/runs`, {
    summary: "The last runs that changed something or failed",
    access: "syncs.read",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(SyncRun) }),
  }),
  bring: post(`${base}/{sync}/import`, {
    summary: "Copy the secrets that are over there into the folder of the sync",
    access: "syncs.manage",
    agent: "confirm",
    body: z.object({ replace: z.boolean().default(false).describe("Also replace secrets that exist here.") }),
    response: z.object({
      written: z.array(z.string()),
      skipped: z.array(z.string()),
      requestId: id.nullable(),
    }),
  }),
  delete: del(`${base}/{sync}`, {
    summary: "Stop a sync. What it wrote stays there unless its removal is chosen",
    access: "syncs.manage",
    agent: "confirm",
    query: { remove: z.stringbool().default(false).describe("Also delete over there what this sync made.") },
    response: done,
  }),
  choices: post("/v1/projects/{project}/connections/{connection}/choices", {
    summary: "What the other service has to choose from, for one field of a target",
    access: "syncs.manage",
    agent: "read",
    quiet: true,
    body: z.object({ kind, field: z.string().max(60), target: target.default({}) }),
    response: z.object({ items: z.array(z.object({ value: z.string(), label: z.string() })) }),
  }),
};
