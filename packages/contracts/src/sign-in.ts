import { z } from "zod";
import { del, done, get, id, name, patch, pem, post, secret, slug, when } from "./route";

const text = z.string().trim().min(1).max(500);
export const domainName = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/, "Such as example.com");

export const signInSettings = {
  oidc: z.object({
    issuer: z.url(),
    clientId: text,
    clientSecret: secret(z.string().min(1).max(2000)),
    scopes: text.default("openid email profile"),
    groupsClaim: text.default("groups"),
    ca: pem.optional(),
  }),
  saml: z.object({
    entityId: text.describe("The name of the identity provider, as its metadata says."),
    signInUrl: z.url(),
    certificates: z.array(pem).min(1).max(5).describe("Put the old and the new one here while the provider changes."),
    emailAttribute: text.default("email"),
    nameAttribute: text.default("name"),
    groupsAttribute: text.default("groups"),
    fromProvider: z
      .boolean()
      .default(false)
      .describe("Allow sign-ins that start at the provider. Less safe: nobody here asked for them."),
  }),
  ldap: z.object({
    url: z.string().regex(/^ldaps?:\/\/[^\s/]+$/, "Starts with ldaps:// or ldap://"),
    startTls: z.boolean().default(false),
    ca: pem.optional(),
    bindDn: text,
    bindPassword: secret(z.string().min(1).max(1000)),
    base: text.describe("Where to search for people."),
    filter: text.includes("{{user}}").default("(|(uid={{user}})(mail={{user}}))"),
    emailAttribute: text.default("mail"),
    nameAttribute: text.default("cn"),
    groupBase: text.optional().describe("Where to search for groups."),
    groupFilter: text.default("(member={{dn}})"),
  }),
} satisfies Record<string, z.ZodType>;
export type SignInKind = keyof typeof signInSettings;
export type SignInSettings<K extends SignInKind> = z.output<(typeof signInSettings)[K]>;
const kind = z.enum(["oidc", "saml", "ldap"]);
const settings = z.record(z.string().max(60), z.unknown());
const groups = z
  .array(z.object({ from: text.describe("The name of the group there."), group: id }))
  .max(500)
  .describe("Groups that follow the other system at each sign-in.");

export const Connection = z.object({
  id,
  kind,
  name: z.string(),
  settings,
  hasSecret: z.boolean(),
  role: z.string(),
  groups,
  disabled: z.boolean(),
  /** What to type at the provider. */
  addresses: z.object({ callback: z.string(), entity: z.string(), start: z.string() }),
  createdAt: when,
});
export const Domain = z.object({
  id,
  domain: z.string(),
  record: z.object({ name: z.string(), value: z.string() }).describe("The TXT record that proves the domain is yours."),
  verified: z.boolean(),
  enforced: z.boolean(),
  recoveryCodes: z.number(),
  createdAt: when,
});
export const signIn = {
  find: post("/v1/public/sign-in/find", {
    summary: "Ways to sign in for an email address",
    access: "public",
    agent: "never",
    quiet: true,
    body: z.object({ email: z.email().max(300) }),
    response: z.object({
      connections: z.array(z.object({ id, name: z.string(), kind })),
      enforced: z.boolean(),
    }),
  }),
  recover: post("/v1/public/sign-in/recover", {
    summary: "Let an owner in with a password for 15 minutes, although the domain asks for single sign-on",
    access: "public",
    agent: "never",
    quiet: true,
    body: z.object({ email: z.email().max(300), code: secret(z.string().max(100)) }),
    response: done,
  }),
  connections: get("/v1/sign-in/connections", {
    summary: "Systems that people sign in with",
    access: "sign-in.manage",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(Connection) }),
  }),
  create: post("/v1/sign-in/connections", {
    summary: "Connect a system that people sign in with",
    access: "sign-in.manage",
    agent: "never",
    status: 201,
    body: z.object({
      kind,
      name,
      settings: secret(settings),
      role: slug.default("member"),
      groups: groups.default([]),
    }),
    response: Connection,
  }),
  update: patch("/v1/sign-in/connections/{connection}", {
    summary: "Change how people sign in",
    access: "sign-in.manage",
    agent: "never",
    body: z.object({ name, settings: secret(settings), role: slug, groups, disabled: z.boolean() }).partial(),
    response: Connection,
  }),
  delete: del("/v1/sign-in/connections/{connection}", {
    summary: "Take a way to sign in away. The people stay members",
    access: "sign-in.manage",
    agent: "never",
    response: done,
  }),
  domains: get("/v1/sign-in/domains", {
    summary: "Email domains of the organisation",
    access: "sign-in.manage",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(Domain) }),
  }),
  addDomain: post("/v1/sign-in/domains", {
    summary: "Add an email domain. It counts once it is verified",
    access: "sign-in.manage",
    agent: "write",
    status: 201,
    body: z.object({ domain: domainName }),
    response: Domain,
  }),
  verifyDomain: post("/v1/sign-in/domains/{domain}/verify", {
    summary: "Look for the TXT record",
    access: "sign-in.manage",
    agent: "write",
    response: Domain,
  }),
  enforce: post("/v1/sign-in/domains/{domain}/enforce", {
    summary: "Let people of this domain in through single sign-on only, or not any more",
    access: "sign-in.manage",
    agent: "never",
    body: z.object({ on: z.boolean() }),
    response: z.object({
      domain: Domain,
      recoveryCodes: secret(z.array(z.string())).describe("Shown once. For owners, when the provider does not work."),
    }),
  }),
  removeDomain: del("/v1/sign-in/domains/{domain}", {
    summary: "Remove a domain",
    access: "sign-in.manage",
    agent: "never",
    response: done,
  }),
};

export const directorySettings = {
  scim: z.object({}),
  github: z.object({
    organization: z.string().regex(/^[\w.-]{1,100}$/),
    token: secret(z.string().min(1).max(1000)).describe("A token that may read members and teams."),
    address: z.url().default("https://api.github.com").describe("Another one for GitHub Enterprise Server."),
    teams: z.array(z.string().max(100)).max(200).default([]).describe("Slugs. Empty means all teams."),
  }),
} satisfies Record<string, z.ZodType>;
export const Directory = z.object({
  id,
  kind: z.enum(["scim", "github"]),
  name: z.string(),
  settings,
  hasSecret: z.boolean(),
  role: z.string(),
  hint: z.string().nullable(),
  address: z.string().nullable().describe("Where the other system sends its messages."),
  people: z.number(),
  groups: z.number(),
  lastSeenAt: when.nullable(),
  lastError: z.string().nullable(),
  createdAt: when,
});
export const directories = {
  list: get("/v1/directories", {
    summary: "Systems that tell who works here",
    access: "sign-in.manage",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(Directory) }),
  }),
  create: post("/v1/directories", {
    summary: "Connect a directory: SCIM, or the teams of GitHub",
    access: "sign-in.manage",
    agent: "never",
    status: 201,
    body: z.object({
      kind: z.enum(["scim", "github"]),
      name,
      settings: secret(settings).default({}),
      role: slug.default("member"),
    }),
    response: Directory.extend({ token: secret(z.string()).nullable().describe("Shown once, for SCIM.") }),
  }),
  update: patch("/v1/directories/{directory}", {
    summary: "Change a directory",
    access: "sign-in.manage",
    agent: "never",
    body: z.object({ name, settings: secret(settings), role: slug, newToken: z.boolean() }).partial(),
    response: Directory.extend({ token: secret(z.string()).nullable() }),
  }),
  sync: post("/v1/directories/{directory}/sync", {
    summary: "Look now who is in the teams",
    access: "sign-in.manage",
    agent: "write",
    response: Directory,
  }),
  delete: del("/v1/directories/{directory}", {
    summary: "Disconnect a directory. Its groups become ordinary groups",
    access: "sign-in.manage",
    agent: "never",
    response: done,
  }),
};

export const OauthApp = z.object({
  id,
  name: z.string(),
  hint: z.string(),
  redirectUris: z.array(z.string()),
  scopes: z.array(z.string()),
  mayExchange: z.boolean(),
  tokenSeconds: z.number(),
  people: z.number().describe("How many people allowed it."),
  createdAt: when,
});
const app = {
  name,
  redirectUris: z.array(z.url().max(500)).max(20),
  scopes: z.array(z.string().max(60)).min(1).max(100).describe("Names of actions, such as secrets.read"),
  mayExchange: z.boolean(),
  tokenSeconds: z.number().int().min(60).max(86_400),
};
export const oauthApps = {
  list: get("/v1/oauth-apps", {
    summary: "Your own programs that act for people",
    access: "agents.manage",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(OauthApp) }),
  }),
  create: post("/v1/oauth-apps", {
    summary: "Register a program",
    access: "agents.manage",
    agent: "never",
    status: 201,
    body: z.object({
      ...app,
      mayExchange: app.mayExchange.default(false),
      tokenSeconds: app.tokenSeconds.default(3600),
    }),
    response: OauthApp.extend({ clientSecret: secret(z.string()) }),
  }),
  update: patch("/v1/oauth-apps/{app}", {
    summary: "Change a program. Tokens it already has are narrowed too",
    access: "agents.manage",
    agent: "never",
    body: z.object({ ...app, newSecret: z.boolean() }).partial(),
    response: OauthApp.extend({ clientSecret: secret(z.string()).nullable() }),
  }),
  delete: del("/v1/oauth-apps/{app}", {
    summary: "Remove a program and end every token it has",
    access: "agents.manage",
    agent: "never",
    response: done,
  }),
  look: get("/v1/oauth-apps/request", {
    summary: "Which program asks, and for what",
    access: "signed-in",
    agent: "never",
    quiet: true,
    query: {
      client_id: id,
      redirect_uri: z.string().max(1000),
      response_type: z.literal("code"),
      scope: z.string().max(5000).optional(),
      code_challenge: z.string().regex(/^[\w-]{43}$/),
      code_challenge_method: z.literal("S256"),
      state: z.string().max(2000).optional(),
    },
    response: z.object({
      name: z.string(),
      returnsTo: z.string(),
      scopes: z.array(z.object({ action: z.string(), says: z.string() })),
    }),
  }),
  approve: post("/v1/oauth-apps/approve", {
    summary: "Let a program act for me",
    access: "signed-in",
    agent: "never",
    body: z.object({
      client_id: id,
      redirect_uri: z.string().max(1000),
      scope: z.string().max(5000).optional(),
      code_challenge: z.string().regex(/^[\w-]{43}$/),
      state: z.string().max(2000).optional(),
    }),
    response: z.object({ redirect: secret(z.string()) }),
  }),
};
