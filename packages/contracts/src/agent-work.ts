import { z } from "zod";
import { path } from "./projects";
import { del, done, get, id, name, page, paging, patch, pem, post, secret, slug, when } from "./route";

/** Where a value comes from. It is looked up when it is needed, so a change there counts at once. */
export const Source = z.union([
  z.object({
    environment: slug,
    path: path.default("/"),
    secret: z.string().trim().min(1).max(200).describe("The name of the secret."),
  }),
  z.object({
    dynamic: name.describe(
      "The name of a dynamic secret. Each session gets a credential of its own, which ends with it.",
    ),
    part: z.string().trim().min(1).max(60).describe("Such as password."),
  }),
]);
export type Source = z.infer<typeof Source>;

const methods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;
const header = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/, "Use letters, digits and dashes.")
  .refine(
    (text) =>
      !/^(host|connection|content-length|transfer-encoding|upgrade|te|trailer|keep-alive|proxy-.*)$/i.test(text),
    "This one belongs to the connection.",
  );
/** `api.example.com`, `*.example.com`, `intern.example.com:8443` or `http://intern.example.com:8080`. A star stands for one part. */
export const hostPattern = z
  .string()
  .trim()
  .toLowerCase()
  .max(260)
  .regex(
    /^(http:\/\/)?(\*\.)?[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*(:\d{1,5})?$/,
    "Write api.example.com, *.example.com or intern.example.com:8443. Begin with http:// only for a server without TLS.",
  );
const pathPrefix = z
  .string()
  .trim()
  .max(500)
  .regex(/^\/[^\s?#]*$/, "Begin with / and leave out ? and #.");
const tool = z.string().trim().min(1).max(200);

const ca = pem.optional().describe("The certificate it signs its own with. Leave it out when a public authority did.");
const none = z.object({ type: z.literal("none") });
const bearer = z.object({
  type: z.literal("bearer"),
  header: header.default("Authorization"),
  prefix: z.string().trim().max(40).default("Bearer").describe("The word before the value. Empty for a bare key."),
  value: Source,
});
const basic = z.object({
  type: z.literal("basic"),
  username: z.union([z.string().max(300), Source]),
  password: Source,
});
const aws = z.object({
  type: z.literal("aws"),
  keyId: Source,
  secretKey: Source,
  sessionToken: Source.optional(),
});
const headers = z
  .array(z.object({ name: header, value: z.union([z.string().max(2000), Source]) }))
  .max(20)
  .default([])
  .describe("Sent with every request, besides the credential.");
const host = z.string().trim().min(1).max(255);
const port = (usual: number) => z.number().int().min(1).max(65_535).default(usual);
const tls = z.enum(["on", "off"]).default("on");
const login = { username: z.union([z.string().max(300), Source]), password: Source.optional() };

/** What an agent can reach, and how the credential gets into a request without passing through the agent. */
export const agentServiceKinds = {
  http: {
    title: "HTTP API",
    settings: z.object({
      hosts: z.array(hostPattern).min(1).max(20),
      credential: z.discriminatedUnion("type", [bearer, basic, aws, none]).default({ type: "none" }),
      headers,
      replace: z
        .array(
          z.object({
            text: z.string().min(6).max(200).describe("What the agent writes in its place."),
            value: Source,
            in: z.array(z.enum(["path", "query", "headers", "body"])).min(1),
          }),
        )
        .max(20)
        .default([])
        .describe(
          "For programs that insist on a token of their own: the agent has a stand-in, and it becomes the value.",
        ),
      ca,
      methods: z.array(z.enum(methods)).default([]).describe("Empty means all."),
      paths: z.array(pathPrefix).max(100).default([]).describe("Beginnings of paths. Empty means all."),
    }),
  },
  mcp: {
    title: "MCP server",
    settings: z.object({
      url: z.url({ protocol: /^https?$/ }).max(500),
      credential: z.discriminatedUnion("type", [bearer, basic, none]).default({ type: "none" }),
      headers,
      tools: z.array(tool).max(500).default([]).describe("Names of tools. Empty means all."),
      ca,
    }),
  },
  postgresql: {
    title: "PostgreSQL",
    settings: z.object({ host, port: port(5432), database: z.string().trim().min(1).max(100), tls, ca, ...login }),
  },
  mysql: {
    title: "MySQL",
    settings: z.object({ host, port: port(3306), database: z.string().trim().max(100).default(""), tls, ca, ...login }),
  },
  redis: { title: "Redis", settings: z.object({ host, port: port(6379), tls, ca, ...login }) },
  ssh: {
    title: "SSH",
    settings: z.object({
      host,
      port: port(22),
      username: login.username,
      password: Source.optional(),
      privateKey: Source.optional(),
      hostKey: z
        .string()
        .trim()
        .regex(/^(ssh-|ecdsa-)\S+ [A-Za-z0-9+/=]+/, "Paste a line such as ssh-ed25519 AAAA…, from ssh-keyscan.")
        .describe("The key that the server proves itself with. `ssh-keyscan -t ed25519 <host>` shows it."),
    }),
  },
} as const;
export type AgentServiceKind = keyof typeof agentServiceKinds;
export const agentServiceKindNames = Object.keys(agentServiceKinds) as [AgentServiceKind, ...AgentServiceKind[]];
const kind = z.enum(agentServiceKindNames);
const settings = z.record(z.string(), z.unknown());

/** Services that many teams use, so nobody has to look up which header they want. */
export const agentServiceTemplates = {
  openai: { title: "OpenAI", hosts: ["api.openai.com"], variables: ["OPENAI_API_KEY"] },
  anthropic: {
    title: "Anthropic",
    hosts: ["api.anthropic.com"],
    header: "x-api-key",
    variables: ["ANTHROPIC_API_KEY"],
  },
  gemini: {
    title: "Google Gemini",
    hosts: ["generativelanguage.googleapis.com"],
    header: "x-goog-api-key",
    variables: ["GEMINI_API_KEY"],
  },
  openrouter: { title: "OpenRouter", hosts: ["openrouter.ai"], variables: ["OPENROUTER_API_KEY"] },
  github: { title: "GitHub", hosts: ["api.github.com"], variables: ["GITHUB_TOKEN", "GH_TOKEN"] },
  "github-git": { title: "GitHub, for git", hosts: ["github.com"], user: "x-access-token", variables: [] },
  gitlab: { title: "GitLab", hosts: ["gitlab.com"], header: "PRIVATE-TOKEN", variables: ["GITLAB_TOKEN"] },
  slack: { title: "Slack", hosts: ["slack.com", "*.slack.com"], variables: ["SLACK_BOT_TOKEN"] },
  stripe: { title: "Stripe", hosts: ["api.stripe.com"], variables: ["STRIPE_API_KEY"] },
  notion: { title: "Notion", hosts: ["api.notion.com"], variables: ["NOTION_TOKEN"] },
  linear: { title: "Linear", hosts: ["api.linear.app"], prefix: "", variables: ["LINEAR_API_KEY"] },
  sentry: { title: "Sentry", hosts: ["sentry.io", "*.sentry.io"], variables: ["SENTRY_AUTH_TOKEN"] },
  cloudflare: { title: "Cloudflare", hosts: ["api.cloudflare.com"], variables: ["CLOUDFLARE_API_TOKEN"] },
  vercel: { title: "Vercel", hosts: ["api.vercel.com"], variables: ["VERCEL_TOKEN"] },
  npm: { title: "npm registry", hosts: ["registry.npmjs.org"], variables: ["NPM_TOKEN"] },
} as const satisfies Record<
  string,
  { title: string; hosts: string[]; header?: string; prefix?: string; user?: string; variables: string[] }
>;

const approvers = z
  .array(z.object({ kind: z.enum(["user", "group"]), id: z.string().max(100) }))
  .max(50)
  .default([])
  .describe("Empty means the person whose agent it is, and for a machine the administrators of the project.");
const AskFirst = z.object({
  methods: z.array(z.enum(methods)).default([]),
  paths: z.array(pathPrefix).max(100).default([]),
  tools: z.array(tool).max(500).default([]),
  approvers,
});
const Hook = z.object({
  url: z.url({ protocol: /^https?$/ }).max(500),
  methods: z.array(z.enum(methods)).default([]),
  paths: z.array(pathPrefix).max(100).default([]),
  tools: z.array(tool).max(500).default([]),
});
const variableName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,199}$/, "Use letters, digits and _.");
const variables = z
  .record(variableName, z.string().max(2000))
  .describe("What the program of the agent finds in its environment. Everybody who may start it can read them.");

export const AgentService = z.object({
  id,
  name: slug,
  kind,
  settings,
  variables,
  ask: AskFirst.nullable(),
  hook: Hook.nullable(),
  bundles: z.array(z.object({ id, name: z.string() })),
  createdAt: when,
  updatedAt: when,
});
const service = {
  name: slug.describe("Agents and logs call it by this name."),
  settings,
  variables: variables.default({}),
  ask: AskFirst.nullable()
    .default(null)
    .describe("What a person has to approve first. Without methods, paths and tools that is everything."),
  hook: Hook.nullable()
    .default(null)
    .describe("A server of yours that is asked before each request, and answers with allow or deny."),
};
const changed = z.object({ sessions: z.number().describe("How many running sessions have the change now.") });
const inProject = "/v1/projects/{project}/agent";
export const agentServices = {
  list: get(`${inProject}/services`, {
    summary: "What agents can reach in this project",
    access: "bundles.read",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(AgentService) }),
  }),
  create: post(`${inProject}/services`, {
    summary: "Let agents reach something without seeing its credential",
    access: "bundles.manage",
    agent: "never",
    status: 201,
    body: z.object({ kind, ...service }),
    response: AgentService.extend({
      hookKey: secret(z.string()).nullable().describe("Your server checks with it who asks. Shown once."),
    }),
  }),
  update: patch(`${inProject}/services/{service}`, {
    summary: "Change what agents can reach. Running sessions have the change within two seconds",
    access: "bundles.manage",
    agent: "never",
    body: z
      .object({
        name: service.name,
        settings,
        variables,
        ask: AskFirst.nullable(),
        hook: Hook.nullable(),
      })
      .partial(),
    response: AgentService.extend({ hookKey: secret(z.string()).nullable(), ...changed.shape }),
  }),
  check: post(`${inProject}/services/{service}/check`, {
    summary: "Look whether every credential of a service is there",
    access: "bundles.manage",
    agent: "read",
    quiet: true,
    response: z.object({ problems: z.array(z.string()) }),
  }),
  delete: del(`${inProject}/services/{service}`, {
    summary: "Remove a service from every bundle",
    access: "bundles.manage",
    agent: "never",
    response: done.extend(changed.shape),
  }),
};

const skillFields = {
  name: slug,
  description: z.string().trim().min(1).max(1000).describe("Agents decide by it whether they read the rest."),
  text: z.string().trim().min(1).max(200_000).describe("What to do, in Markdown."),
};
export const Skill = z.object({ id, ...skillFields, updatedAt: when });
export const skills = {
  list: get(`${inProject}/skills`, {
    summary: "Instructions that agents of this project share",
    access: "bundles.read",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(Skill) }),
  }),
  create: post(`${inProject}/skills`, {
    summary: "Write down how something is done, for every agent",
    access: "bundles.manage",
    agent: "confirm",
    status: 201,
    body: z.object(skillFields),
    response: Skill,
  }),
  update: patch(`${inProject}/skills/{skill}`, {
    summary: "Change shared instructions",
    access: "bundles.manage",
    agent: "confirm",
    body: z.object(skillFields).partial(),
    response: Skill,
  }),
  delete: del(`${inProject}/skills/{skill}`, {
    summary: "Remove shared instructions",
    access: "bundles.manage",
    agent: "confirm",
    response: done,
  }),
};

const seconds = z
  .number()
  .int()
  .min(60)
  .max(30 * 86_400);
const member = z.object({ kind: z.enum(["user", "group", "machine"]), id: z.string().max(100) });
export const Bundle = z.object({
  id,
  name: slug,
  description: z.string(),
  project: z.object({ slug: z.string(), name: z.string() }),
  services: z.array(z.object({ id, name: z.string(), kind })),
  skills: z.array(z.object({ id, name: z.string() })),
  elsewhere: z.enum(["refuse", "open"]),
  hosts: z.array(z.string()),
  variables,
  longest: z.number(),
  members: z.array(member.extend({ name: z.string() })),
  running: z.number().describe("Sessions that run with it now."),
  createdAt: when,
  updatedAt: when,
});
const bundle = {
  name: slug,
  description: z.string().trim().max(500),
  services: z.array(z.string().min(1).max(100)).max(200).describe("Their ids or their names."),
  skills: z.array(z.string().min(1).max(100)).max(200).describe("Their ids or their names."),
  elsewhere: z
    .enum(["refuse", "open"])
    .describe("What happens with addresses that no service covers. `open` lets them through without a credential."),
  hosts: z.array(hostPattern).max(200).describe("Let through without a credential, such as a package registry."),
  variables,
  longest: seconds.describe("How many seconds a session may last."),
  members: z.array(member).max(500).describe("Who may start agents with it. They need no right to read the secrets."),
};
export const bundles = {
  list: get(`${inProject}/bundles`, {
    summary: "Bundles: what one kind of agent gets",
    access: "bundles.read",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(Bundle) }),
  }),
  mine: get("/v1/agent/bundles", {
    summary: "Bundles that I may start an agent with",
    access: "agents.use",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(Bundle.omit({ members: true, variables: true })) }),
  }),
  create: post(`${inProject}/bundles`, {
    summary: "Make a bundle",
    access: "bundles.manage",
    agent: "never",
    status: 201,
    body: z.object({
      ...bundle,
      description: bundle.description.default(""),
      services: bundle.services.default([]),
      skills: bundle.skills.default([]),
      elsewhere: bundle.elsewhere.default("refuse"),
      hosts: bundle.hosts.default([]),
      variables: variables.default({}),
      longest: bundle.longest.default(8 * 3600),
      members: bundle.members.default([]).describe("Who may start agents with it. Empty means you."),
    }),
    response: Bundle,
  }),
  update: patch(`${inProject}/bundles/{bundle}`, {
    summary: "Change a bundle. Running sessions have the change within two seconds",
    access: "bundles.manage",
    agent: "never",
    body: z.object(bundle).partial(),
    response: Bundle.extend(changed.shape),
  }),
  delete: del(`${inProject}/bundles/{bundle}`, {
    summary: "Delete a bundle and stop its sessions",
    access: "bundles.manage",
    agent: "never",
    response: done.extend(changed.shape),
  }),
};

export const agentSessionStates = ["running", "stopped", "expired"] as const;
export const AgentSession = z.object({
  id,
  name: z.string(),
  task: z.string(),
  state: z.enum(agentSessionStates),
  project: z.object({ slug: z.string(), name: z.string() }),
  bundle: z.object({ id: id.nullable(), name: z.string() }),
  services: z.array(z.string()).describe("What it may reach."),
  holder: z.object({ kind: z.string(), id: z.string(), name: z.string() }),
  parent: id.nullable(),
  mine: z.boolean(),
  requests: z.number(),
  refused: z.number(),
  waiting: z.number().describe("Requests that a person has to decide on."),
  seenAt: when.nullable(),
  createdAt: when,
  expiresAt: when,
  endedAt: when.nullable(),
  endedBy: z.string().nullable(),
});
export const agentRequestOutcomes = ["allowed", "refused", "waiting", "failed"] as const;
const AgentRequest = z.object({
  id,
  at: when,
  service: z.string().nullable(),
  method: z.string(),
  target: z.string().describe("Host and path, without the query."),
  tool: z.string().nullable(),
  status: z.number().nullable(),
  outcome: z.enum(agentRequestOutcomes),
  reason: z.string().nullable(),
  ms: z.number(),
});
const start = {
  name: z.string().trim().min(1).max(100).default("Agent"),
  task: z.string().trim().max(2000).default("").describe("What it is for. Whoever approves something sees it."),
  seconds: seconds.optional().describe("As long as the bundle allows when left out, but eight hours at most."),
  services: z.array(z.string().max(100)).max(200).optional().describe("Fewer than the bundle has, by their names."),
};
const WithToken = AgentSession.extend({
  token: secret(z.string()).describe("For the agent. It opens nothing but the proxy. Shown once."),
});
const Started = WithToken.extend({
  key: secret(z.string()).describe(
    "For a proxy that serves only this session. Keep it away from the agent. Shown once.",
  ),
});
export const agentSessions = {
  list: get("/v1/agent/sessions", {
    summary: "Agent sessions: mine, or all that I may stop",
    access: "agents.use",
    agent: "never",
    quiet: true,
    query: {
      ...paging,
      state: z.enum(["running", "over"]).default("running"),
      project: z.string().max(100).optional(),
    },
    response: page(AgentSession),
  }),
  get: get("/v1/agent/sessions/{session}", {
    summary: "One agent session",
    access: "agents.use",
    agent: "never",
    quiet: true,
    response: AgentSession,
  }),
  start: post("/v1/agent/sessions", {
    summary: "Start a session: what one agent may do, for how long and for what",
    access: "agents.use",
    agent: "never",
    status: 201,
    body: z.object({ project: z.string().max(100), bundle: z.string().max(100), ...start }),
    response: Started,
  }),
  stop: post("/v1/agent/sessions/{session}/stop", {
    summary: "Stop an agent and everything it started. Open connections are cut within two seconds",
    access: "agents.use",
    agent: "never",
    response: AgentSession,
  }),
  stopAll: post("/v1/agent/sessions/stop", {
    summary: "Stop every agent session that I may stop",
    access: "agents.use",
    agent: "never",
    body: z.object({
      project: z.string().max(100).optional(),
      mine: z.boolean().default(false).describe("Only my own."),
    }),
    response: z.object({ stopped: z.number() }),
  }),
  requests: get("/v1/agent/sessions/{session}/requests", {
    summary: "What an agent asked for",
    access: "agents.use",
    agent: "never",
    quiet: true,
    query: { ...paging, outcome: z.enum(agentRequestOutcomes).optional(), search: z.string().max(200).optional() },
    response: page(AgentRequest),
  }),
};

export const agentAskStates = ["open", "approved", "refused", "used", "expired"] as const;
/** What a person decides on. It has everything that will be sent, as the agent wrote it. */
export const AgentAsk = z.object({
  id,
  state: z.enum(agentAskStates),
  session: z.object({ id, name: z.string(), task: z.string(), holder: z.string() }),
  project: z.object({ slug: z.string(), name: z.string() }),
  service: z.string(),
  kind,
  title: z.string().describe("Such as `POST api.stripe.com/v1/refunds`."),
  mayDecide: z.boolean(),
  createdAt: when,
  expiresAt: when,
  decidedAt: when.nullable(),
  decidedBy: z.string().nullable(),
  note: z.string().nullable(),
});
export const AgentAskDetails = AgentAsk.extend({
  request: z.object({
    method: z.string(),
    url: z.string(),
    headers: z.array(z.tuple([z.string(), z.string()])),
    body: z.string().describe("Text, or base64 when it is none."),
    bodyIsText: z.boolean(),
  }),
});
export const agentAsks = {
  list: get("/v1/agent/asks", {
    summary: "What agents want to do and need a person for",
    access: "agents.use",
    agent: "never",
    quiet: true,
    query: { ...paging, state: z.enum(["open", "decided"]).default("open") },
    response: page(AgentAsk),
  }),
  get: get("/v1/agent/asks/{ask}", {
    summary: "Exactly what would be sent",
    access: "agents.use",
    agent: "never",
    quiet: true,
    response: AgentAskDetails,
  }),
  decide: post("/v1/agent/asks/{ask}/decide", {
    summary: "Let exactly this request through once, or refuse it",
    access: "agents.use",
    agent: "never",
    body: z.object({
      decision: z.enum(["approve", "refuse"]),
      note: z.string().trim().max(500).default("").describe("The agent reads it when you refuse."),
    }),
    response: AgentAsk,
  }),
};

const AgentProxy = z.object({
  id,
  name: z.string(),
  hint: z.string(),
  address: z.string().nullable(),
  version: z.string().nullable(),
  fingerprint: z.string().nullable().describe("Of the certificate that agents have to trust."),
  online: z.boolean(),
  seenAt: when.nullable(),
  createdAt: when,
});
const ProxyWithToken = AgentProxy.extend({ token: secret(z.string()).describe("Shown once.") });
export const proxies = {
  list: get("/v1/agent/proxies", {
    summary: "Proxies that agents go through",
    access: "agents.manage",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(AgentProxy) }),
  }),
  create: post("/v1/agent/proxies", {
    summary: "Add a proxy that runs in a network of yours. Its token is shown once",
    access: "agents.manage",
    agent: "never",
    status: 201,
    body: z.object({ name }),
    response: ProxyWithToken,
  }),
  newToken: post("/v1/agent/proxies/{proxy}/token", {
    summary: "Give a proxy a new token. What runs with the old one gets no credentials any more",
    access: "agents.manage",
    agent: "never",
    response: ProxyWithToken,
  }),
  delete: del("/v1/agent/proxies/{proxy}", {
    summary: "Remove a proxy",
    access: "agents.manage",
    agent: "never",
    response: done,
  }),
};

const http = {
  hosts: z.array(z.string()),
  headers: z.array(z.object({ name: z.string(), value: secret(z.string()) })),
  aws: z
    .object({ keyId: z.string(), secretKey: secret(z.string()), sessionToken: secret(z.string()).nullable() })
    .nullable(),
  replace: z.array(
    z.object({
      text: z.string(),
      value: secret(z.string()),
      in: z.array(z.enum(["path", "query", "headers", "body"])),
    }),
  ),
  methods: z.array(z.string()),
  paths: z.array(z.string()),
  tools: z.array(z.string()),
  ca: z.string().nullable(),
};
const socket = {
  host: z.string(),
  port: z.number(),
  database: z.string(),
  tls: z.boolean(),
  ca: z.string().nullable(),
  username: z.string(),
  password: secret(z.string()).nullable(),
  privateKey: secret(z.string()).nullable(),
  hostKey: z.string().nullable(),
};
/** One service with its credential, as only a proxy ever gets it. */
export const OpenService = z.object({
  id,
  name: z.string(),
  kind,
  problem: z.string().nullable().describe("Why it cannot be used now, such as a secret that is gone."),
  http: z.object(http).nullable(),
  socket: z.object(socket).nullable(),
  ask: AskFirst.omit({ approvers: true }).nullable(),
  hook: Hook.extend({ key: secret(z.string()) }).nullable(),
  hide: z.array(secret(z.string())).describe("Covered in whatever comes back."),
});
export type OpenService = z.infer<typeof OpenService>;
export const OpenSession = z.object({
  id,
  name: z.string(),
  holder: z.object({ kind: z.string(), id: z.string(), name: z.string() }),
  revision: z.string(),
  expiresAt: when,
  elsewhere: z.enum(["refuse", "open"]),
  hosts: z.array(z.string()),
  services: z.array(OpenService),
});
export type OpenSession = z.infer<typeof OpenSession>;
const token = secret(z.string().max(200));
const proof = token.describe("The token of the proxy, or the key of the one session that it serves.");
export const broker = {
  hello: post("/v1/broker/hello", {
    summary: "A proxy says that it is there",
    access: "public",
    quiet: true,
    body: z.object({
      proof,
      address: z.string().max(300).nullable().default(null),
      version: z.string().max(40),
      fingerprint: z.string().max(200),
    }),
    response: done,
  }),
  open: post("/v1/broker/open", {
    summary: "What a session may do, with the credentials. For proxies only",
    access: "public",
    quiet: true,
    sensitive: true,
    body: z.object({ proof, token }),
    response: OpenSession,
  }),
  check: post("/v1/broker/check", {
    summary: "Which sessions still run, and in which revision. Asked every second",
    access: "public",
    quiet: true,
    body: z.object({ proof, sessions: z.array(id).max(5000) }),
    response: z.object({
      sessions: z.array(z.object({ id, revision: z.string() })).describe("One that is missing has ended."),
    }),
  }),
  ask: post("/v1/broker/ask", {
    summary: "Ask a person about one request, or hear what they said",
    access: "public",
    quiet: true,
    body: z.object({
      proof,
      token,
      service: id,
      title: z.string().max(500),
      request: AgentAskDetails.shape.request,
      wait: z.number().int().min(0).max(25).default(0).describe("How many seconds to wait for the answer."),
    }),
    response: z.object({ id, state: z.enum(agentAskStates), note: z.string().nullable() }),
  }),
  report: post("/v1/broker/report", {
    summary: "What agents asked for since the last report",
    access: "public",
    quiet: true,
    body: z.object({
      proof,
      requests: z
        .array(AgentRequest.omit({ id: true }).extend({ session: id, target: z.string().max(2000) }))
        .max(1000),
    }),
    response: done,
  }),
  setUp: post("/v1/broker/set-up", {
    summary: "What the program of an agent needs before it starts. No credential is in it",
    access: "public",
    quiet: true,
    body: z.object({ token }),
    response: z.object({
      id,
      name: z.string(),
      task: z.string(),
      expiresAt: when,
      variables,
      services: z.array(
        z.object({
          name: z.string(),
          kind,
          about: z.string().describe("Where it is, such as a host or an address."),
          database: z.string().nullable(),
          username: z.string().nullable(),
          asks: z.boolean().describe("A person has to approve at least some of it."),
        }),
      ),
      skills: z.array(z.object(skillFields)),
    }),
  }),
  child: post("/v1/broker/child", {
    summary: "An agent hands a part of what it may do to another one",
    access: "public",
    quiet: true,
    body: z.object({ token, ...start }),
    // Never with a key: whoever has a session and its key can read the credentials.
    response: WithToken,
  }),
  leave: post("/v1/broker/leave", {
    summary: "An agent is done. Its session ends",
    access: "public",
    quiet: true,
    body: z.object({ token }),
    response: done,
  }),
};
