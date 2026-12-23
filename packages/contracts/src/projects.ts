import { z } from "zod";
import { RuleSchema } from "./organizations";
import { del, done, flag, get, id, name, page, paging, patch, post, put, secret, slug, when } from "./route";

export const path = z
  .string()
  .max(500)
  .regex(/^\/$|^(\/[A-Za-z0-9_-]+)+$/, "A path looks like /api/db.")
  .default("/");
export const secretName = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[^\s/=:]+$/, "A name has no spaces and none of / = :");
const value = z.string().max(1_000_000);
/** The name that a file had. It becomes the name of a file again, so it holds no path. */
export const fileName = z
  .string()
  .min(1)
  .max(200)
  .regex(/^(?!\.{1,2}$)[^/\\\p{Cc}]+$/u, "Only the name of the file, without its folder.");
/** In bytes. In base64 it is a third longer, and a value has room for that. */
export const largestFile = 750_000;
export const base64 = z
  .string()
  .max(1_000_000)
  .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/, "This is not base64.");
export const SecretFile = z.object({ name: z.string(), size: z.number().describe("In bytes.") });
const file = SecretFile.nullable().describe("Set when it is a file. Its value is then what is in it, in base64.");

export const Environment = z.object({
  id,
  name: z.string(),
  slug: z.string(),
  position: z.number(),
});
export const Project = z.object({
  id,
  name: z.string(),
  slug: z.string(),
  description: z.string(),
  deletionProtected: z.boolean(),
  keepVersions: z.number(),
  certificateAlerts: z.array(z.number()).describe("How many days before a certificate ends people are told."),
  environments: z.array(Environment),
  createdAt: when,
  deletedAt: when.nullable(),
});
export const Grant = z.object({
  id,
  principal: z.object({
    kind: z.enum(["user", "machine", "group"]),
    id: z.string(),
    name: z.string(),
  }),
  role: z.string().nullable(),
  rules: z.array(RuleSchema).nullable(),
  reason: z.string(),
  startsAt: when,
  expiresAt: when.nullable(),
});

export const projects = {
  list: get("/v1/projects", {
    quiet: true,
    summary: "Projects I can see",
    access: "signed-in",
    agent: "read",
    query: { deleted: flag },
    response: z.object({ items: z.array(Project) }),
  }),
  create: post("/v1/projects", {
    summary: "Make a project with development, staging and production",
    access: "projects.create",
    agent: "write",
    status: 201,
    body: z.object({
      name,
      slug: slug.optional(),
      description: z.string().max(500).default(""),
      template: id.optional(),
    }),
    response: Project,
  }),
  get: get("/v1/projects/{project}", {
    summary: "One project and what I may do in it",
    access: "project.read",
    agent: "read",
    quiet: true,
    response: Project.extend({ actions: z.array(z.string()) }),
  }),
  update: patch("/v1/projects/{project}", {
    summary: "Change a project",
    access: "project.update",
    agent: "confirm",
    body: z
      .object({
        name,
        slug,
        description: z.string().max(500),
        deletionProtected: z.boolean(),
        keepVersions: z.number().int().min(0).max(1000),
        certificateAlerts: z
          .array(z.number().int().min(1).max(365))
          .max(10)
          .transform((days) => [...new Set(days)].sort((a, b) => b - a)),
      })
      .partial(),
    response: Project,
  }),
  delete: del("/v1/projects/{project}", {
    summary: "Delete a project; it can be restored for 30 days",
    access: "project.delete",
    agent: "never",
    response: done,
  }),
  restore: post("/v1/projects/{project}/restore", {
    summary: "Bring a deleted project back",
    access: "project.delete",
    agent: "never",
    response: Project,
  }),
  rotateKey: post("/v1/projects/{project}/rotate-key", {
    summary: "Encrypt new values with a new project key",
    access: "project.update",
    agent: "confirm",
    response: z.object({ version: z.number() }),
  }),
  createEnvironment: post("/v1/projects/{project}/environments", {
    summary: "Add an environment",
    access: "environments.manage",
    agent: "write",
    status: 201,
    body: z.object({ name, slug: slug.optional() }),
    response: Environment,
  }),
  updateEnvironment: patch("/v1/projects/{project}/environments/{environment}", {
    summary: "Rename or move an environment",
    access: "environments.manage",
    agent: "write",
    body: z.object({ name, slug, position: z.number().int().min(0).max(1000) }).partial(),
    response: Environment,
  }),
  deleteEnvironment: del("/v1/projects/{project}/environments/{environment}", {
    summary: "Delete an environment and everything in it",
    access: "environments.manage",
    agent: "never",
    response: done,
  }),
  access: get("/v1/projects/{project}/access", {
    quiet: true,
    summary: "Who has access",
    access: "access.read",
    agent: "read",
    response: z.object({ items: z.array(Grant) }),
  }),
  grant: post("/v1/projects/{project}/access", {
    summary: "Give a role, or extra rights, for ever or until a time",
    access: "access.manage",
    agent: "confirm",
    status: 201,
    body: z
      .object({
        principal: z.object({
          kind: z.enum(["user", "machine", "group"]),
          id: z.string().max(100),
        }),
        role: slug.optional(),
        rules: z.array(RuleSchema).min(1).max(50).optional(),
        expiresAt: when.optional(),
        reason: z.string().max(300).default(""),
      })
      .refine((v) => !!v.role !== !!v.rules, "Give either a role or rules."),
    response: Grant,
  }),
  revoke: del("/v1/projects/{project}/access/{grant}", {
    summary: "Take access away",
    access: "access.manage",
    agent: "confirm",
    response: done,
  }),
};

const at = { environment: slug.describe("The slug or id of the environment.").or(id), path };
export const Folder = z.object({ id, path: z.string() });
const Change = z.object({
  name: z.string(),
  path: z.string(),
  kind: z.enum(["create", "update", "delete"]),
});
export const folders = {
  list: get("/v1/projects/{project}/folders", {
    summary: "Folders of an environment",
    access: "secrets.list",
    agent: "read",
    quiet: true,
    query: at,
    response: z.object({ items: z.array(Folder) }),
  }),
  create: post("/v1/projects/{project}/folders", {
    summary: "Make a folder",
    access: "folders.manage",
    agent: "write",
    status: 201,
    body: z.object(at),
    response: Folder,
  }),
  move: post("/v1/projects/{project}/folders/move", {
    summary: "Rename or move a folder with everything in it",
    access: "folders.manage",
    agent: "write",
    body: z.object({ ...at, to: path }),
    response: done,
  }),
  delete: post("/v1/projects/{project}/folders/delete", {
    summary: "Delete a folder and what is in it",
    access: "folders.manage",
    agent: "confirm",
    body: z.object(at),
    response: done,
  }),
  compare: get("/v1/projects/{project}/compare", {
    quiet: true,
    summary: "Compare folders across environments: what is missing and what differs",
    access: "secrets.list",
    agent: "read",
    query: {
      path,
      ...paging,
      limit: z.coerce.number().int().min(1).max(500).default(100),
      search: z.string().max(200).optional(),
      different: flag,
    },
    response: page(
      z.object({
        name: z.string(),
        different: z.boolean(),
        environments: z.array(
          z.object({
            environment: z.string(),
            state: z.enum(["set", "empty", "missing", "imported"]),
            group: z.number().nullable().describe("Equal numbers mean equal values."),
          }),
        ),
      }),
    ).extend({ total: z.number() }),
  }),
  replicate: post("/v1/projects/{project}/replicate", {
    summary: "Copy a folder to other environments. Without `apply` it only shows the differences",
    access: "secrets.read",
    agent: "confirm",
    body: z.object({
      from: slug,
      path,
      to: z.array(slug).min(1).max(20),
      overwrite: z.boolean().default(false),
      apply: z.boolean().default(false),
    }),
    response: z.object({
      applied: z.boolean(),
      requests: z.array(id).describe("Set for each environment where the copy waits for approval."),
      changes: z.array(Change.extend({ environment: z.string() })),
    }),
  }),
  imports: get("/v1/projects/{project}/imports", {
    quiet: true,
    summary: "Imports of a folder, in order",
    access: "secrets.list",
    agent: "read",
    query: at,
    response: z.object({
      items: z.array(z.object({ id, environment: z.string(), path: z.string(), position: z.number() })),
    }),
  }),
  setImports: put("/v1/projects/{project}/imports", {
    summary:
      "Set the imports of a folder. A later import wins over an earlier one, and the folder itself wins over all",
    access: "imports.manage",
    agent: "confirm",
    body: z.object({ ...at, imports: z.array(z.object({ environment: slug, path })).max(50) }),
    response: done,
  }),
};

const Metadata = z.record(z.string().max(100), z.string().max(1000));
export const Secret = z.object({
  id,
  name: z.string(),
  path: z.string(),
  environment: z.string(),
  version: z.number(),
  tags: z.array(z.string()),
  personal: z.boolean(),
  value: secret(z.string()).nullable().describe("Null when it was not asked for, or may not be read."),
  comment: z.string().nullable().describe("Null when the value may not be read, and in a list without values."),
  metadata: Metadata.nullable().describe("As with the comment."),
  reminder: z.object({ everyDays: z.number(), note: z.string().optional() }).nullable(),
  managedBy: z.string().nullable(),
  file,
  from: z.string().nullable().describe("The folder it is imported from."),
  updatedAt: when,
});
export const SecretWrite = z
  .object({
    name: secretName,
    value: value.optional(),
    file: z
      .object({ name: fileName })
      .optional()
      .describe("Makes it a file. The value is what is in it, in base64. A new value without this is text."),
    comment: z.string().max(5000).optional(),
    metadata: Metadata.optional(),
    tags: z.array(z.string().max(60)).max(20).optional(),
    reminder: z
      .object({ everyDays: z.number().int().min(1).max(3650), note: z.string().max(300).optional() })
      .nullable()
      .optional(),
    newName: secretName.optional(),
    version: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("The version you saw. 0 means it must not exist yet. A newer one is a conflict."),
  })
  .refine((it) => !it.file || (!!it.value && base64.safeParse(it.value).success), {
    path: ["value"],
    message: "What is in a file is sent in base64, and it is not empty.",
  });
const Written = z.object({
  commit: id.nullable(),
  secrets: z.array(z.object({ name: z.string(), version: z.number() })),
  request: id.nullable().describe("Set when the change waits for approval."),
});
const VersionInfo = z.object({
  version: z.number(),
  current: z.boolean(),
  value: secret(z.string()).nullable(),
  file,
  commit: id,
  actor: z.string(),
  createdAt: when,
});
export const Commit = z.object({
  id,
  number: z.number(),
  message: z.string(),
  actor: z.object({ kind: z.string(), name: z.string() }),
  createdAt: when,
  changes: z.number(),
});

export const secrets = {
  list: get("/v1/projects/{project}/secrets", {
    quiet: "names-only",
    summary: "Secrets of a folder, with imports and references resolved when asked",
    access: "secrets.list",
    agent: "read",
    sensitive: true,
    query: {
      ...at,
      reveal: flag,
      resolve: flag.describe("Fill references in, and add imported secrets."),
      recursive: flag,
      personal: flag,
      tag: z.string().max(60).optional(),
    },
    response: z.object({ items: z.array(Secret), etag: z.string() }),
  }),
  get: get("/v1/projects/{project}/secrets/{name}", {
    quiet: "names-only",
    summary: "One secret",
    access: "secrets.list",
    agent: "read",
    sensitive: true,
    query: {
      ...at,
      reveal: flag,
      resolve: flag,
      personal: flag,
      version: z.coerce.number().int().min(1).optional(),
    },
    response: Secret,
  }),
  write: post("/v1/projects/{project}/secrets", {
    summary: "Create and change secrets, all or nothing, as one commit",
    access: "secrets.write",
    agent: "write",
    sensitive: true,
    body: z.object({
      ...at,
      message: z.string().max(300).default(""),
      personal: z.boolean().default(false),
      secrets: z.array(SecretWrite).min(1).max(1000),
    }),
    response: Written,
  }),
  delete: post("/v1/projects/{project}/secrets/delete", {
    summary: "Delete secrets as one commit",
    access: "secrets.delete",
    agent: "confirm",
    body: z.object({
      ...at,
      message: z.string().max(300).default(""),
      personal: z.boolean().default(false),
      names: z.array(secretName).min(1).max(1000),
    }),
    response: Written,
  }),
  move: post("/v1/projects/{project}/secrets/move", {
    summary: "Move secrets to another folder or environment",
    access: "secrets.write",
    agent: "confirm",
    body: z.object({
      ...at,
      names: z.array(secretName).min(1).max(1000),
      to: z.object(at),
      overwrite: z.boolean().default(false),
    }),
    response: Written,
  }),
  versions: get("/v1/projects/{project}/secrets/{name}/versions", {
    quiet: "names-only",
    summary: "Every version of a secret",
    access: "secrets.list",
    agent: "read",
    sensitive: true,
    query: { ...at, reveal: flag, personal: flag },
    response: z.object({ items: z.array(VersionInfo) }),
  }),
  restore: post("/v1/projects/{project}/secrets/{name}/restore", {
    summary: "Make an old version the newest one",
    access: "secrets.write",
    agent: "confirm",
    body: z.object({ ...at, version: z.number().int().min(1) }),
    response: Written,
  }),
  search: post("/v1/projects/{project}/search", {
    summary: "Find secrets in every environment by name, or by exact value",
    access: "secrets.list",
    agent: "read",
    body: z
      .object({
        name: z.string().max(200).optional(),
        value: value.optional(),
        limit: z.number().int().min(1).max(200).default(50),
      })
      .refine((v) => v.name || v.value, "Give a name or a value."),
    response: z.object({
      items: z.array(
        Secret.pick({
          id: true,
          name: true,
          path: true,
          environment: true,
          version: true,
          updatedAt: true,
        }),
      ),
    }),
  }),
  commits: get("/v1/projects/{project}/commits", {
    quiet: true,
    summary: "Commits of an environment, newest first",
    access: "secrets.list",
    agent: "read",
    query: { environment: at.environment, path: path.optional(), ...paging },
    response: page(Commit),
  }),
  commit: get("/v1/projects/{project}/commits/{commit}", {
    quiet: "names-only",
    summary: "What a commit changed",
    access: "secrets.list",
    agent: "read",
    sensitive: true,
    query: { reveal: flag },
    response: Commit.extend({
      environment: z.string(),
      differences: z.array(
        Change.extend({
          before: secret(z.string()).nullable(),
          after: secret(z.string()).nullable(),
          files: z
            .object({ before: SecretFile.nullable(), after: SecretFile.nullable() })
            .describe("Set for a side that is a file, when values were asked for. Its value is then in base64."),
          renamedFrom: z.string().nullable(),
        }),
      ),
    }),
  }),
  rollback: post("/v1/projects/{project}/commits/{commit}/rollback", {
    summary:
      "Bring an environment or a folder back to how it was after this commit. Without `apply` it only shows the differences",
    access: "secrets.rollback",
    agent: "confirm",
    body: z.object({ path: path.optional(), apply: z.boolean().default(false) }),
    response: z.object({
      applied: z.boolean(),
      commit: id.nullable(),
      request: id.nullable(),
      changes: z.array(Change),
    }),
  }),
  tags: get("/v1/projects/{project}/tags", {
    quiet: true,
    summary: "Tags",
    access: "secrets.list",
    agent: "read",
    response: z.object({ items: z.array(z.object({ id, name: z.string(), color: z.string() })) }),
  }),
  createTag: post("/v1/projects/{project}/tags", {
    summary: "Make a tag",
    access: "rules.manage",
    agent: "write",
    status: 201,
    body: z.object({
      name: z.string().trim().min(1).max(60),
      color: z.enum(["gray", "red", "amber", "green", "blue", "violet"]).default("gray"),
    }),
    response: z.object({ id, name: z.string(), color: z.string() }),
  }),
  deleteTag: del("/v1/projects/{project}/tags/{tag}", {
    summary: "Delete a tag and take it off every secret",
    access: "rules.manage",
    agent: "confirm",
    response: done,
  }),
};

export const ValidationRule = z.object({
  id,
  name: z.string(),
  environments: z.array(z.string()),
  path: z.string(),
  names: z.string(),
  rule: z.object({
    namePattern: z.string().max(300).optional(),
    valuePattern: z.string().max(300).optional(),
    prefix: z.string().max(100).optional(),
    minLength: z.number().int().min(0).optional(),
    maxLength: z.number().int().min(1).optional(),
    forbidReuse: z.boolean().optional(),
  }),
});
export const rules = {
  list: get("/v1/projects/{project}/rules", {
    quiet: true,
    summary: "Rules for names and values",
    access: "secrets.list",
    agent: "read",
    response: z.object({ items: z.array(ValidationRule) }),
  }),
  create: post("/v1/projects/{project}/rules", {
    summary: "Add a rule for names or values",
    access: "rules.manage",
    agent: "confirm",
    status: 201,
    body: ValidationRule.omit({ id: true }).extend({
      name,
      environments: z.array(z.string().max(100)).min(1).max(20).default(["*"]),
      path: z.string().max(500).default("/**"),
      names: z.string().max(200).default("*"),
    }),
    response: ValidationRule,
  }),
  delete: del("/v1/projects/{project}/rules/{rule}", {
    summary: "Delete a rule",
    access: "rules.manage",
    agent: "confirm",
    response: done,
  }),
};

const sealed = z.base64url().max(1_500_000).describe("Encrypted in your browser. The key stays in the link.");
export const Share = z.object({
  id,
  kind: z.enum(["send", "request"]),
  title: z.string(),
  viewsLeft: z.number().nullable(),
  answered: z.boolean(),
  membersOnly: z.boolean(),
  hasPassword: z.boolean(),
  expiresAt: when,
  createdAt: when,
});
export const shares = {
  list: get("/v1/shares", {
    quiet: true,
    summary: "Links I made",
    access: "shares.create",
    response: z.object({ items: z.array(Share) }),
  }),
  create: post("/v1/shares", {
    summary: "Share something by a link that expires, or ask somebody for it",
    access: "shares.create",
    agent: "never",
    status: 201,
    body: z
      .object({
        kind: z.enum(["send", "request"]),
        title: z.string().max(100).default(""),
        content: sealed.optional(),
        password: z.string().min(4).max(200).optional(),
        views: z.number().int().min(1).max(100).nullable().default(1),
        minutes: z.number().int().min(5).max(525_600).default(1440),
        membersOnly: z.boolean().default(false),
      })
      .refine((v) => v.kind === "request" || !!v.content, "There is nothing to share."),
    response: Share,
  }),
  delete: del("/v1/shares/{share}", {
    summary: "End a link now",
    access: "shares.create",
    agent: "never",
    response: done,
  }),
  answer: get("/v1/shares/{share}/answer", {
    summary: "Read what somebody sent to your request",
    access: "shares.create",
    agent: "never",
    response: z.object({ content: z.string().nullable() }),
  }),
  peek: get("/v1/public/shares/{share}", {
    summary: "What a link is, before it is opened",
    access: "public",
    quiet: true,
    response: Share.pick({
      kind: true,
      title: true,
      membersOnly: true,
      hasPassword: true,
      expiresAt: true,
    }),
  }),
  open: post("/v1/public/shares/{share}/open", {
    summary: "Open a link. This uses up one view",
    access: "public",
    agent: "never",
    body: z.object({ password: z.string().max(200).optional() }),
    response: z.object({ content: z.string() }),
  }),
  fill: post("/v1/public/shares/{share}/fill", {
    summary: "Answer a request for a secret, once",
    access: "public",
    agent: "never",
    body: z.object({ content: sealed, password: z.string().max(200).optional() }),
    response: done,
  }),
};
