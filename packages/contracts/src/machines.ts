import { z } from "zod";
import { attributes, network, Token } from "./organizations";
import { del, done, get, id, main, name, page, paging, patch, pem, post, put, secret, slug, when } from "./route";

const text = z.string().trim().min(1).max(500);
const patterns = z.array(text).max(100);
const some = patterns.min(1);
/** `any-address` proofs work once. `same-address` lets a machine that gets the same proof again use it again from where it is. */
const reuse = z.enum(["never", "same-address"]);
const claims = z.record(z.string().max(100), some).default({});

/**
 * What each way of signing in has to know. `*` in a pattern stands for any
 * text. A list that is empty does not narrow anything, so where a whole cloud
 * could come in, one list has to be filled.
 */
export const machineSettings = {
  universal: z.object({}),
  token: z.object({}),
  aws: z
    .object({
      accounts: main(patterns.default([])),
      principals: main(patterns.default([]).describe("ARNs of roles or users.")),
      reuse: reuse.default("never"),
    })
    .refine((v) => v.accounts.length + v.principals.length > 0, "Name an account or a principal."),
  gcp: z
    .object({
      serviceAccounts: main(patterns.default([])),
      projects: main(patterns.default([])),
      zones: patterns.default([]),
      audiences: patterns.default([]).describe("Empty means the address of this server."),
      reuse: reuse.default("same-address"),
    })
    .refine((v) => v.serviceAccounts.length + v.projects.length > 0, "Name a service account or a project."),
  azure: z.object({
    tenant: z.uuid(),
    principals: some.describe("Object ids of the managed identities or apps."),
    audiences: patterns.default(["https://management.azure.com/"]),
    reuse: reuse.default("same-address"),
  }),
  kubernetes: z.object({
    host: z.url(),
    ca: main(pem.optional()),
    namespaces: some,
    names: some.describe("Names of service accounts."),
    audiences: patterns.default([]).describe("Empty means the audience of the cluster itself."),
    reviewer: secret(z.string().max(20_000))
      .optional()
      .describe("A token that may review tokens. Without it each token reviews itself."),
    reuse: reuse.default("same-address"),
  }),
  oidc: z.object({
    issuer: z.url(),
    audiences: some,
    subjects: some,
    claims,
    ca: pem.optional(),
    // Most platforms make one token for a whole job, and a job calls more than once.
    reuse: reuse.default("same-address"),
  }),
  jwt: z
    .object({
      keys: main(z.array(pem).max(20).default([]).describe("Public keys.")),
      jwks: main(z.url().optional().describe("Or the address of a JWKS file.")),
      issuer: text.optional(),
      audiences: some,
      subjects: some,
      claims,
      reuse: reuse.default("never"),
    })
    .refine((v) => v.keys.length > 0 !== !!v.jwks, "Give either public keys or the address of a JWKS file."),
  ldap: z.object({
    url: z.string().regex(/^ldaps?:\/\/[^\s/]+$/, "Starts with ldaps:// or ldap://"),
    startTls: z.boolean().default(false),
    ca: pem.optional(),
    bindDn: text,
    bindPassword: secret(z.string().min(1).max(1000)),
    base: text.describe("Where to search."),
    filter: text.includes("{{user}}").default("(uid={{user}})"),
    attributes: claims.describe("Attributes the entry must have."),
  }),
  tls: z.object({
    ca: pem.describe("The certificate authority that issued the certificates."),
    names: some.describe("Common name or alternative name of the certificate."),
  }),
  spiffe: z
    .object({
      trustDomain: text,
      ids: some.describe("Such as spiffe://example.org/ns/*/sa/api"),
      audiences: some,
      bundle: main(
        z.string().max(100_000).optional().meta({ "x-lines": true, description: "The trust bundle as JWKS." }),
      ),
      bundleUrl: main(z.url().optional().describe("Or the address of the bundle.")),
      reuse: reuse.default("never"),
    })
    .refine((v) => !!v.bundle !== !!v.bundleUrl, "Give either the bundle or its address."),
  alicloud: z.object({ principals: some.describe("ARNs of roles or users."), reuse: reuse.default("never") }),
  oci: z.object({ tenancy: text, users: some, reuse: reuse.default("never") }),
} satisfies Record<string, z.ZodType>;
export type MachineKind = keyof typeof machineSettings;
export type MachineSettings<K extends MachineKind> = z.output<(typeof machineSettings)[K]>;
export const machineKinds = Object.keys(machineSettings) as [MachineKind, ...MachineKind[]];
const kind = z.enum(machineKinds);
const settings = z.record(z.string().max(60), z.unknown());

const limits = {
  networks: z.array(network).max(100).default([]),
  tokenSeconds: z.number().int().min(60).max(31_536_000).default(3600).describe("How long a token works."),
  tokenMaxUses: z.number().int().min(1).max(1_000_000).nullable().default(null),
};
export const SignInMethod = z.object({
  id,
  kind,
  template: z.object({ id, name: z.string() }).nullable(),
  settings,
  hasSecret: z.boolean(),
  ...limits,
  createdAt: when,
});
export const Machine = z.object({
  id,
  name: z.string(),
  role: z.string(),
  attributes,
  disabled: z.boolean(),
  methods: z.array(kind),
  lastUsedAt: when.nullable(),
  createdAt: when,
});
export const ClientSecret = z.object({
  id,
  label: z.string(),
  hint: z.string(),
  uses: z.number(),
  maxUses: z.number().nullable(),
  expiresAt: when.nullable(),
  createdAt: when,
});
const proofToken = z.string().min(1).max(50_000);
const signed = z.object({
  url: z.string().max(10_000).optional(),
  headers: z.record(z.string().max(100), z.string().max(10_000)).default({}),
  body: z.string().max(10_000).optional(),
});

export const machines = {
  list: get("/v1/machines", {
    summary: "Machine identities",
    access: "machines.read",
    agent: "read",
    quiet: true,
    query: { ...paging, search: z.string().max(100).optional() },
    response: page(Machine),
  }),
  get: get("/v1/machines/{machine}", {
    summary: "One machine identity and how it signs in",
    access: "machines.read",
    agent: "read",
    quiet: true,
    response: Machine.extend({
      signIn: z.array(SignInMethod),
      clientSecrets: z.array(ClientSecret),
      tokens: z.array(Token.omit({ limits: true }).extend({ uses: z.number(), maxUses: z.number().nullable() })),
      projects: z.array(z.object({ slug: z.string(), name: z.string(), role: z.string().nullable() })),
    }),
  }),
  create: post("/v1/machines", {
    summary: "Make a machine identity",
    access: "machines.manage",
    agent: "write",
    status: 201,
    body: z.object({ name, role: slug.default("none"), attributes: attributes.default({}) }),
    response: Machine,
  }),
  update: patch("/v1/machines/{machine}", {
    summary: "Change a machine identity",
    access: "machines.manage",
    agent: "confirm",
    body: z.object({ name, role: slug, attributes, disabled: z.boolean() }).partial(),
    response: Machine,
  }),
  delete: del("/v1/machines/{machine}", {
    summary: "Delete a machine identity and everything it holds",
    access: "machines.manage",
    agent: "confirm",
    response: done,
  }),
  cutOff: post("/v1/machines/{machine}/cut-off", {
    summary: "Cut a leaked identity off everywhere, now",
    access: "machines.manage",
    agent: "write",
    response: z.object({ tokens: z.number(), clientSecrets: z.number() }),
  }),
  setMethod: put("/v1/machines/{machine}/methods/{kind}", {
    summary: "Set one way for a machine to sign in",
    access: "machines.manage",
    agent: "confirm",
    body: z.object({
      template: id.nullable().default(null).describe("Settings shared with other identities. Its own settings win."),
      settings: secret(settings).default({}),
      ...limits,
    }),
    response: SignInMethod,
  }),
  deleteMethod: del("/v1/machines/{machine}/methods/{kind}", {
    summary: "Take a way to sign in away, and end the tokens it gave",
    access: "machines.manage",
    agent: "confirm",
    response: done,
  }),
  createClientSecret: post("/v1/machines/{machine}/client-secrets", {
    summary: "Make a client secret. It is shown once",
    access: "machines.manage",
    agent: "never",
    status: 201,
    body: z.object({
      label: z.string().trim().max(100).default(""),
      days: z.number().int().min(1).max(3650).nullable().default(null),
      maxUses: z.number().int().min(1).max(1_000_000).nullable().default(null),
    }),
    response: ClientSecret.extend({ clientId: id, clientSecret: secret(z.string()) }),
  }),
  revokeClientSecret: del("/v1/machines/{machine}/client-secrets/{secret}", {
    summary: "Revoke a client secret",
    access: "machines.manage",
    agent: "confirm",
    response: done,
  }),
  createToken: post("/v1/machines/{machine}/tokens", {
    summary: "Make a token for a machine that cannot sign in by itself",
    access: "machines.manage",
    agent: "never",
    status: 201,
    body: z.object({ name, days: z.number().int().min(1).max(3650).default(90) }),
    response: Token.extend({ token: secret(z.string()) }),
  }),
  revokeToken: del("/v1/machines/{machine}/tokens/{token}", {
    summary: "Revoke a token of a machine",
    access: "machines.manage",
    agent: "confirm",
    response: done,
  }),
  signIn: post("/v1/public/machines/sign-in", {
    summary: "Sign a machine in with a proof of who it is",
    access: "public",
    agent: "never",
    sensitive: true,
    body: z.discriminatedUnion("method", [
      z.object({ method: z.literal("universal"), clientId: id, clientSecret: secret(z.string().max(200)) }),
      z.object({
        method: z.enum(["gcp", "azure", "kubernetes", "oidc", "jwt", "tls", "spiffe"]),
        machine: id,
        token: secret(proofToken),
      }),
      z.object({
        method: z.literal("ldap"),
        machine: id,
        user: z.string().min(1).max(200),
        password: secret(z.string().max(1000)),
      }),
      z.object({ method: z.enum(["aws", "alicloud", "oci"]), machine: id, request: secret(signed) }),
    ]),
    response: z.object({
      token: secret(z.string()),
      expiresAt: when,
      machine: z.object({ id, name: z.string() }),
    }),
  }),
};

export const MachineTemplate = z.object({
  id,
  name: z.string(),
  kind,
  settings,
  hasSecret: z.boolean(),
  machines: z.number(),
  createdAt: when,
});
export const machineTemplates = {
  list: get("/v1/machine-templates", {
    summary: "Shared settings for machine sign-in",
    access: "machines.read",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(MachineTemplate) }),
  }),
  create: post("/v1/machine-templates", {
    summary: "Share settings between machine identities",
    access: "machines.manage",
    agent: "confirm",
    status: 201,
    body: z.object({ name, kind, settings: secret(settings) }),
    response: MachineTemplate,
  }),
  update: patch("/v1/machine-templates/{template}", {
    summary: "Change shared settings, for every identity that uses them",
    access: "machines.manage",
    agent: "confirm",
    body: z.object({ name, settings: secret(settings) }).partial(),
    response: MachineTemplate,
  }),
  delete: del("/v1/machine-templates/{template}", {
    summary: "Delete shared settings nobody uses",
    access: "machines.manage",
    agent: "confirm",
    response: done,
  }),
};
