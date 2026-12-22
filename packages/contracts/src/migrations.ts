import { z } from "zod";
import type { ConnectionKind } from "./connections";
import { id, main, name, picked, post, slug } from "./route";

const text = z.string().trim().min(1).max(500);
const pick = picked(text);
const region = main(
  z
    .string()
    .regex(/^[a-z]{2}(-[a-z]+)+-\d$/, "Such as eu-central-1.")
    .optional(),
);
/** Tools without environments need to be told where things go. */
const layout = {
  layout: z
    .enum(["one", "first-folder"])
    .default("one")
    .describe("Everything goes into one environment, or the first folder is the environment."),
  environment: main(slug.default("prod")).describe("The environment for everything that no folder names."),
};
const objects = z
  .boolean()
  .default(true)
  .describe("A value that is a JSON object becomes a folder with one secret for each field.");

const MigrationFile = z.object({
  path: z.string().min(1).max(500).describe("Such as api/.env.production. Folders become folders."),
  content: z.string().max(1_000_000),
});

/** Every place that secrets can be moved from. */
export const migrationKinds = {
  infisical: { title: "Infisical", connection: "infisical", source: z.object({ project: pick }) },
  "hashicorp-vault": {
    title: "HashiCorp Vault, OpenBao",
    connection: "hashicorp-vault",
    source: z.object({
      mount: pick.describe("A key-value engine, of the first or the second version."),
      path: main(z.string().max(500).default("")).describe("Only what is inside this folder."),
      ...layout,
    }),
  },
  doppler: { title: "Doppler", connection: "doppler", source: z.object({ project: pick }) },
  "aws-secrets-manager": {
    title: "AWS Secrets Manager",
    connection: "aws",
    source: z.object({
      region,
      prefix: main(z.string().max(500).default("")).describe("Only secrets whose name starts like this."),
      ...layout,
      objects,
    }),
  },
  "aws-parameter-store": {
    title: "AWS Parameter Store",
    connection: "aws",
    source: z.object({
      region,
      path: main(
        z
          .string()
          .max(500)
          .regex(/^\/$|^(\/[\w.-]+)+$/, "Such as /shop/prod.")
          .default("/"),
      ).describe("Only what is inside this folder."),
      ...layout,
      objects,
    }),
  },
  "gcp-secret-manager": {
    title: "Google Secret Manager",
    connection: "google-cloud",
    source: z.object({ project: pick, ...layout, objects }),
  },
  "azure-key-vault": {
    title: "Azure Key Vault",
    connection: "azure",
    source: z.object({
      vault: text.describe("The name of the vault, or its whole address outside the public cloud."),
      ...layout,
      objects,
    }),
  },
  files: {
    title: ".env",
    connection: null,
    source: z.object({
      name: name.default("Files").describe("What the new project is called."),
      environment: main(slug.default("dev")).describe("The environment of files that name none, such as .env."),
      files: z.array(MigrationFile).min(1).max(1000),
    }),
  },
} satisfies Record<string, { title: string; connection: ConnectionKind | null; source: z.ZodObject }>;

export type MigrationKind = keyof typeof migrationKinds;
export type MigrationSource<K extends MigrationKind> = z.output<(typeof migrationKinds)[K]["source"]>;
const kinds = Object.keys(migrationKinds) as [MigrationKind, ...MigrationKind[]];
const kind = z.enum(kinds);
const connection = id.optional().describe("The connection to read with. Files need none.");
const source = z.record(z.string().max(60), z.unknown()).describe("What to read. Each kind has its own fields.");

/** Things that a report names because nothing here takes their place by itself, and what to do about each. */
export const leftovers = {
  member: "People with access there. Invite them here.",
  group: "Groups there. Make them here and give them access.",
  machine: "Identities and tokens of machines. Make new ones here.",
  policy: "Approval policies. Set them up here.",
  sync: "Syncs to other services. Set them up here, then switch them off there.",
  webhook: "Webhooks. Add them here.",
  rotation: "Rotations. Set them up here before you switch them off there.",
  "rotated-secret": "Changed by a rotation there. The value of today was taken.",
  "dynamic-secret": "Dynamic secrets. Set them up here.",
  replication: "Copies that are kept in step there. Here they became imports.",
  import: "Imports of something that is not moved.",
  reference: "References that have no equal here. The value that they lead to today was taken.",
  "hidden-value": "Values that this connection may not read. They were left out.",
  "managed-secret": "Kept by another service over there. They were left out.",
  "disabled-secret": "Switched off over there. They were left out.",
  "deleted-secret": "Deleted over there, or without any value. They were left out.",
  certificate: "Certificates. They were left out.",
  binary: "Not text, so stored as base64.",
  "value-type": "A number, a list or an object there. Here it is text.",
  "long-text": "A comment or a detail was too long, so its end was cut off.",
  "too-large": "Values that are too large. They were left out.",
  "version-history": "Older versions stay over there.",
  "skipped-file": "Not a file with secrets, or only an example.",
  "unreadable-file": "Files that cannot be read. The line with the mistake is named.",
  overridden: "Replaced by another file of the same environment.",
  protected: "Imports in a protected folder. Set them here once the change is approved.",
  unread: "This connection may not see these, so look at them yourself.",
} as const;
export type LeftoverKind = keyof typeof leftovers;
export const Leftover = z.object({
  kind: z.enum(Object.keys(leftovers) as [LeftoverKind, ...LeftoverKind[]]),
  name: z.string().describe("What it is called over there."),
  where: z.string().optional(),
  count: z.number().optional(),
});
export type Leftover = z.infer<typeof Leftover>;

const Sum = z.object({
  count: z.number(),
  checksum: z.string().describe("Over every folder, name and value. It gives nothing away about them."),
});
export const MigrationReport = z.object({
  id: z.string().describe("Send it back to write: exactly this is carried out, or nothing."),
  project: z.object({ name: z.string(), slug: z.string(), isNew: z.boolean() }),
  environments: z.array(
    z.object({
      slug: z.string(),
      name: z.string(),
      isNew: z.boolean(),
      there: z.number(),
      create: z.number(),
      update: z.number(),
      keep: z.number().describe("Different here, and left as they are."),
      same: z.number(),
      needsApproval: z.boolean(),
      check: z
        .object({ there: Sum, here: Sum, matches: z.boolean() })
        .nullable()
        .describe("Read back after writing. Null before that, and where the change waits for an approval."),
    }),
  ),
  changes: z.array(
    z.object({
      environment: z.string(),
      path: z.string(),
      name: z.string(),
      kind: z.enum(["create", "update", "keep"]),
    }),
  ),
  folders: z.number().describe("Folders that are made."),
  imports: z.number().describe("Folders whose imports are set."),
  tags: z.array(z.string()).describe("Tags that are made."),
  references: z.number().describe("Secrets that refer to others, written in our way."),
  renamed: z.array(
    z.object({
      kind: z.enum(["environment", "folder", "secret"]),
      from: z.string(),
      to: z.string(),
      where: z.string(),
    }),
  ),
  leftovers: z.array(Leftover).describe("What has no equal here, or was not taken along."),
  written: z.boolean(),
  requests: z.array(id).describe("Changes that wait for an approval."),
});

const wanted = z.object({
  kind,
  connection,
  source,
  to: z
    .object({ project: z.string().min(1).max(100), name, slug })
    .partial()
    .default({})
    .describe("An existing project, or the name of a new one. Empty means a new one that is called as it is there."),
  environments: z
    .record(slug, slug)
    .refine((all) => new Set(Object.values(all)).size === Object.keys(all).length, "Two of them would become one.")
    .optional()
    .describe("Only these, and what each is called here: {production: prod}. Everything when it is missing."),
  replace: z.boolean().default(false).describe("Also change secrets that are here already with another value."),
});
export const migrations = {
  choices: post("/v1/migrations/choices", {
    summary: "What the other tool has to choose from, for one field of a source",
    access: "connections.manage",
    agent: "read",
    quiet: true,
    body: z.object({ kind, connection: id, field: z.string().max(60) }),
    response: z.object({ items: z.array(z.object({ value: z.string(), label: z.string() })) }),
  }),
  compare: post("/v1/migrations/compare", {
    summary: "Read another tool and say what moving from it would do. Nothing is written",
    access: "signed-in",
    agent: "read",
    slow: true,
    body: wanted,
    response: MigrationReport,
  }),
  write: post("/v1/migrations/write", {
    summary: "Move everything over, then read it back and compare. All of it happens, or nothing",
    access: "signed-in",
    agent: "confirm",
    slow: true,
    body: wanted.extend({ id: z.string().max(100).optional().describe("The id of the report that you saw.") }),
    response: MigrationReport,
  }),
};
