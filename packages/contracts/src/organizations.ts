import { z } from "zod";
import { del, done, get, id, name, page, paging, patch, post, secret, slug, when } from "./route";

export const RuleSchema = z.object({
  effect: z.enum(["allow", "deny"]),
  actions: z.array(z.string().max(60)).min(1).max(100),
  environments: z.array(z.string().max(100)).max(50).optional(),
  paths: z.array(z.string().max(500)).max(50).optional(),
  names: z.array(z.string().max(200)).max(50).optional(),
  tags: z.array(z.string().max(60)).max(50).optional(),
});
export const timeZone = z.string().refine((zone) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}, "This is not a time zone.");
export const attributes = z.record(z.string().regex(/^[\w.-]{1,60}$/), z.string().max(200));
export const network = z.union([z.cidrv4(), z.cidrv6(), z.ipv4(), z.ipv6()]);

export const Organization = z.object({
  id,
  name: z.string(),
  slug: z.string(),
  timeZone: z.string(),
  parentId: id.nullable(),
  settings: z.object({
    requireSecondFactor: z.boolean().optional(),
    allowedNetworks: z.array(z.string()).optional(),
    auditRetentionDays: z.number().optional(),
    sharing: z.object({ maxDays: z.number(), external: z.boolean() }).optional(),
  }),
  createdAt: when,
});
export const Session = z.object({
  actor: z.object({
    kind: z.enum(["user", "machine", "agent"]),
    id: z.string(),
    name: z.string(),
    email: z.string().nullable(),
    secondFactor: z.boolean().nullable(),
    assumedBy: z.object({ id: z.string(), name: z.string() }).nullable(),
  }),
  organization: Organization.nullable(),
  /** What the role allows, so a screen can hide what would be refused. */
  actions: z.array(z.string()),
  needsSecondFactor: z.boolean(),
  /** Runs this server. */
  administrator: z.boolean(),
  /** Whether they have seen the tour of the dashboard. Whoever has no dashboard needs none. */
  toured: z.boolean(),
  /** This server sells plans. Without that there are no plans and no limits. */
  plans: z.boolean(),
  /** The organisation that was chosen, when nobody gets in at the moment. */
  stopped: z.object({ name: z.string(), state: z.enum(["suspended", "closed"]) }).nullable(),
});
export const Member = z.object({
  id,
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.string(),
  attributes,
  suspended: z.boolean(),
  secondFactor: z.boolean(),
  createdAt: when,
});
export const Invitation = z.object({
  id,
  email: z.string(),
  role: z.string(),
  expiresAt: when,
  createdAt: when,
});
export const Role = z.object({
  id: id.nullable(),
  scope: z.enum(["organization", "project"]),
  slug: z.string(),
  name: z.string(),
  description: z.string(),
  rules: z.array(RuleSchema),
  builtIn: z.boolean(),
});

export const organizations = {
  signIn: get("/v1/public/sign-in", {
    summary: "How one can sign in here",
    access: "public",
    quiet: true,
    response: z.object({
      signUp: z.boolean(),
      providers: z.array(z.enum(["google", "github", "gitlab"])),
    }),
  }),
  session: get("/v1/session", {
    summary: "Who am I, where, and what may I do",
    access: "signed-in",
    response: Session,
    agent: "read",
    quiet: true,
  }),
  list: get("/v1/organizations", {
    summary: "Organisations I belong to",
    access: "signed-in",
    quiet: true,
    response: z.object({
      items: z.array(
        z.object({
          id,
          name: z.string(),
          slug: z.string(),
          role: z.string(),
          parentId: id.nullable(),
          state: z.enum(["open", "suspended", "closed"]),
          reason: z.string().nullable(),
          /** When a closed one is deleted for good. */
          deletedAt: when.nullable(),
        }),
      ),
    }),
  }),
  create: post("/v1/organizations", {
    summary: "Make an organisation and enter it",
    access: "signed-in",
    agent: "never",
    status: 201,
    body: z.object({
      name,
      timeZone: timeZone.default("UTC"),
      parent: z.boolean().default(false).describe("Make it a sub-organisation of the current one."),
    }),
    response: Organization,
  }),
  subs: get("/v1/organization/subs", {
    summary: "Sub-organisations of this one",
    access: "organization.create-sub",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(z.object({ id, name: z.string(), members: z.number(), createdAt: when })) }),
  }),
  enter: post("/v1/organizations/{organization}/enter", {
    summary: "Work in another organisation",
    access: "signed-in",
    agent: "never",
    response: Organization,
  }),
  update: patch("/v1/organization", {
    summary: "Change the current organisation",
    access: "organization.update",
    agent: "confirm",
    body: z
      .object({
        name,
        timeZone,
        settings: z
          .object({
            requireSecondFactor: z.boolean(),
            allowedNetworks: z.array(network).max(200),
            auditRetentionDays: z.number().int().min(1).max(3650),
            sharing: z.object({ maxDays: z.number().int().min(1).max(365), external: z.boolean() }),
          })
          .partial(),
      })
      .partial(),
    response: Organization,
  }),
  close: post("/v1/organization/close", {
    summary: "Close the current organisation. It is deleted after 30 days",
    access: "organization.delete",
    agent: "never",
    body: z.object({ name: z.string().describe("The name of the organisation, to be sure.") }),
    response: done,
  }),
  reopen: post("/v1/organizations/{organization}/reopen", {
    summary: "Open an organisation again that its owner closed",
    access: "signed-in",
    agent: "never",
    response: done,
  }),
  members: get("/v1/members", {
    summary: "Members",
    quiet: true,
    access: "members.read",
    agent: "read",
    query: { ...paging, search: z.string().max(100).optional() },
    response: page(Member),
  }),
  updateMember: patch("/v1/members/{member}", {
    summary: "Change the role, attributes or state of a member",
    access: "members.manage",
    agent: "confirm",
    body: z.object({ role: slug, attributes, suspended: z.boolean() }).partial(),
    response: Member,
  }),
  removeMember: del("/v1/members/{member}", {
    summary: "Remove a member, or leave",
    access: "signed-in",
    agent: "confirm",
    response: done,
  }),
  assumeMember: post("/v1/members/{member}/assume", {
    summary: "See the product as this member",
    access: "members.assume",
    agent: "never",
    body: z.object({ reason: z.string().trim().min(3).max(300) }),
    response: done,
  }),
  stopAssuming: post("/v1/session/stop-assuming", {
    summary: "Be yourself again",
    access: "signed-in",
    agent: "write",
    response: done,
  }),
  invitations: get("/v1/invitations", {
    summary: "Open invitations",
    quiet: true,
    access: "members.read",
    response: z.object({ items: z.array(Invitation) }),
  }),
  invite: post("/v1/invitations", {
    summary: "Invite somebody by email",
    access: "members.manage",
    agent: "confirm",
    status: 201,
    body: z.object({ email: z.email().toLowerCase(), role: slug.default("member") }),
    response: Invitation.extend({
      link: secret(z.string()).describe("Shown once. Send it yourself when no mail server is set up."),
    }),
  }),
  cancelInvitation: del("/v1/invitations/{invitation}", {
    summary: "Cancel an invitation",
    access: "members.manage",
    agent: "confirm",
    response: done,
  }),
  acceptInvitation: post("/v1/invitations/accept", {
    summary: "Join with an invitation",
    access: "signed-in",
    agent: "never",
    body: z.object({ token: z.string().max(200) }),
    response: Organization,
  }),
  roles: get("/v1/roles", {
    summary: "Built-in roles and your own",
    quiet: true,
    access: "roles.read",
    agent: "read",
    query: { scope: z.enum(["organization", "project"]).optional() },
    response: z.object({ items: z.array(Role) }),
  }),
  actions: get("/v1/roles/actions", {
    summary: "Everything a role can allow",
    access: "roles.read",
    agent: "read",
    quiet: true,
    response: z.object({
      organization: z.record(z.string(), z.string()),
      project: z.record(z.string(), z.string()),
      placed: z.array(z.string()),
    }),
  }),
  createRole: post("/v1/roles", {
    summary: "Make a role",
    access: "roles.manage",
    agent: "confirm",
    status: 201,
    body: z.object({
      scope: z.enum(["organization", "project"]),
      slug,
      name,
      description: z.string().max(300).default(""),
      rules: z.array(RuleSchema).max(100),
    }),
    response: Role,
  }),
  updateRole: patch("/v1/roles/{role}", {
    summary: "Change a role",
    access: "roles.manage",
    agent: "confirm",
    body: z.object({ name, description: z.string().max(300), rules: z.array(RuleSchema).max(100) }).partial(),
    response: Role,
  }),
  deleteRole: del("/v1/roles/{role}", {
    summary: "Delete a role nobody has",
    access: "roles.manage",
    agent: "confirm",
    response: done,
  }),
};

export const jobs = {
  failed: get("/v1/jobs/failed", {
    quiet: true,
    summary: "Background work that failed for good and waits for somebody",
    access: "audit.read",
    agent: "read",
    response: z.object({
      items: z.array(
        z.object({
          id,
          job: z.string(),
          details: z.record(z.string(), z.unknown()),
          failedAt: when,
        }),
      ),
    }),
  }),
  retry: post("/v1/jobs/failed/{job}/retry", {
    summary: "Try it again",
    access: "audit.manage",
    agent: "confirm",
    response: done,
  }),
};

export const Token = z.object({
  id,
  name: z.string(),
  kind: z.string(),
  hint: z.string(),
  expiresAt: when.nullable(),
  lastUsedAt: when.nullable(),
  createdAt: when,
  limits: z.array(RuleSchema).nullable(),
});
export const tokens = {
  list: get("/v1/tokens", {
    quiet: true,
    summary: "My personal tokens",
    access: "signed-in",
    response: z.object({ items: z.array(Token) }),
  }),
  create: post("/v1/tokens", {
    summary: "Make a personal token for this organisation",
    access: "signed-in",
    agent: "never",
    sensitive: true,
    status: 201,
    body: z.object({
      name,
      days: z.number().int().min(1).max(365).default(90),
      limits: z.array(RuleSchema).max(50).optional(),
    }),
    response: Token.extend({ token: secret(z.string()) }),
  }),
  revokeSelf: del("/v1/tokens/current", {
    summary: "End the token this request was made with",
    access: "signed-in",
    agent: "never",
    response: done,
  }),
  revoke: del("/v1/tokens/{token}", {
    summary: "Revoke one of my tokens",
    access: "signed-in",
    agent: "confirm",
    response: done,
  }),
};

/** Signing in a program without a browser: it shows a code, and a person approves it in the dashboard. */
export const devices = {
  start: post("/v1/public/devices", {
    summary: "Ask to sign in a command line",
    access: "public",
    agent: "never",
    quiet: true,
    status: 201,
    body: z.object({
      name,
      proof: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .describe("SHA-256 of a random text only the program knows."),
    }),
    response: z.object({ id, code: z.string(), page: z.string(), expiresAt: when, everySeconds: z.number() }),
  }),
  claim: post("/v1/public/devices/{device}/claim", {
    summary: "Collect the token, once, after a person said yes",
    access: "public",
    agent: "never",
    sensitive: true,
    quiet: true,
    body: z.object({ secret: z.string().max(200) }),
    response: z.object({
      state: z.enum(["waiting", "ready"]),
      token: secret(z.string()).nullable(),
      person: z.string().nullable(),
      organization: z.object({ id, name: z.string() }).nullable(),
    }),
  }),
  find: get("/v1/devices/{code}", {
    summary: "What asks to be signed in",
    access: "signed-in",
    agent: "never",
    quiet: true,
    response: z.object({ id, name: z.string(), address: z.string(), createdAt: when }),
  }),
  approve: post("/v1/devices/{device}/approve", {
    summary: "Sign the command line in as me",
    access: "signed-in",
    agent: "never",
    body: z.object({ days: z.number().int().min(1).max(365).default(90) }),
    response: done,
  }),
};

/** What a person lets an agent do with their own rights. It never gets more than the person has. */
const agentRights = {
  values: z.boolean().default(false).describe("It may read the values of secrets, not only their names."),
  changes: z.boolean().default(true).describe("It may change things. Big changes still ask twice."),
  days: z.number().int().min(1).max(365).default(30),
};
export const Agent = z.object({
  id,
  name: z.string(),
  values: z.boolean(),
  changes: z.boolean(),
  hint: z.string(),
  createdAt: when,
  expiresAt: when.nullable(),
  lastUsedAt: when.nullable(),
});
/** What an agent's program sends the browser with, as OAuth 2.1 names it. */
const authorization = {
  client_id: z.string().max(4000),
  redirect_uri: z.string().max(1000),
  response_type: z.literal("code"),
  code_challenge: z.string().regex(/^[\w-]{43}$/, "is not a challenge"),
  code_challenge_method: z.literal("S256"),
  state: z.string().max(2000).optional(),
  resource: z.string().max(500).optional(),
};
export const agents = {
  list: get("/v1/agents", {
    summary: "Agents that work in my name",
    access: "agents.use",
    agent: "never",
    quiet: true,
    response: z.object({ items: z.array(Agent) }),
  }),
  create: post("/v1/agents", {
    summary: "Connect an agent with a token, when its program cannot open a browser",
    access: "agents.use",
    agent: "never",
    status: 201,
    body: z.object({ name, ...agentRights }),
    response: Agent.extend({ token: secret(z.string()) }),
  }),
  look: get("/v1/agents/request", {
    summary: "Which program asks to be connected",
    access: "agents.use",
    agent: "never",
    quiet: true,
    query: authorization,
    response: z.object({ name: z.string(), returnsTo: z.string(), local: z.boolean() }),
  }),
  approve: post("/v1/agents/approve", {
    summary: "Connect an agent",
    access: "agents.use",
    agent: "never",
    body: z.object({ request: z.object(authorization), ...agentRights }),
    response: z.object({ redirect: secret(z.string()) }),
  }),
  revoke: del("/v1/agents/{agent}", {
    summary: "Disconnect an agent at once",
    access: "agents.use",
    agent: "never",
    response: done,
  }),
};
