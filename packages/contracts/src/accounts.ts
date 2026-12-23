import { z } from "zod";
import { Source } from "./agent-work";
import type { ConnectionKind } from "./connections";
import { path } from "./projects";
import { del, done, get, id, main, name, page, paging, patch, pem, post, secret, slug, when } from "./route";

const host = main(z.string().trim().min(1).max(255));
const port = (usual: number) => z.number().int().min(1).max(65_535).default(usual);
const ca = pem.optional().describe("The certificate it signs its own with. Leave it out when a public authority did.");
const tls = z
  .enum(["verify", "trust", "off"])
  .default("verify")
  .describe("trust: encrypted, and whoever answers is believed.");
const user = main(z.union([z.string().trim().min(1).max(300), Source]));
const password = main(Source);
const database = z.string().trim().min(1).max(200);
const server = (usual: number) => ({ host, port: port(usual), tls, ca, username: user, password });
/** Letters, digits and what names of regions have in them, because it becomes part of an address. */
const word = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/, "Use letters, digits, dashes and dots.");

/**
 * `browser`: the page itself is the terminal, the editor or the screen.
 * `program`: `hirz connect` leads any program of one's own there.
 */
export const accountWays = ["browser", "program"] as const;
export type AccountWay = (typeof accountWays)[number];
/** What a session looks like: a terminal, statements with tables of answers, a screen, or requests to an API. */
export type AccountShape = "terminal" | "statements" | "screen" | "requests";
type Facts = { title: string; shape: AccountShape; ways: readonly AccountWay[]; settings: z.ZodObject };

const both = ["browser", "program"] as const;
/** Servers, databases and clouds that people sign in to. The credential is a place in the project, and never a value. */
export const accountKinds = {
  ssh: {
    title: "SSH",
    shape: "terminal",
    ways: both,
    settings: z.object({
      host,
      port: port(22),
      username: user,
      privateKey: main(Source.optional()),
      password: main(Source.optional()),
      hostKey: main(
        z
          .string()
          .trim()
          .regex(/^(ssh-|ecdsa-)\S+ [A-Za-z0-9+/=]+/, "Paste a line such as ssh-ed25519 AAAA…, from ssh-keyscan."),
      ).describe("The key that the server proves itself with. `ssh-keyscan -t ed25519 <host>` shows it."),
    }),
  },
  postgresql: {
    title: "PostgreSQL",
    shape: "statements",
    ways: both,
    settings: z.object({ ...server(5432), database: main(database) }),
  },
  cockroachdb: {
    title: "CockroachDB",
    shape: "statements",
    ways: both,
    settings: z.object({ ...server(26_257), database: main(database).default("defaultdb") }),
  },
  mysql: {
    title: "MySQL",
    shape: "statements",
    ways: both,
    settings: z.object({ ...server(3306), database: main(database.optional()) }),
  },
  mssql: {
    title: "Microsoft SQL Server",
    shape: "statements",
    ways: both,
    settings: z.object({ ...server(1433), database: main(database).default("master") }),
  },
  oracledb: {
    title: "Oracle Database",
    shape: "statements",
    ways: ["browser"],
    settings: z.object({
      host,
      port: port(1521),
      tls: tls.default("off"),
      service: main(database).describe("The name of the service, such as FREEPDB1."),
      username: user,
      password,
    }),
  },
  clickhouse: {
    title: "ClickHouse",
    shape: "statements",
    ways: both,
    settings: z.object({
      ...server(8443),
      tls: z.enum(["verify", "off"]).default("verify"),
      database: main(database).default("default"),
    }),
  },
  mongodb: {
    title: "MongoDB",
    shape: "statements",
    ways: both,
    settings: z.object({
      ...server(27_017),
      database: main(database).default("admin"),
      signsInAt: database.default("admin").describe("The database that knows the user."),
    }),
  },
  redis: {
    title: "Redis",
    shape: "statements",
    ways: both,
    settings: z.object({ ...server(6379), username: user.default("default") }),
  },
  snowflake: {
    title: "Snowflake",
    shape: "statements",
    ways: ["browser"],
    settings: z.object({
      account: main(word).describe("Such as myorg-account1."),
      username: user,
      privateKey: main(Source),
      warehouse: z.string().trim().max(200).optional(),
      database: z.string().trim().max(200).optional(),
      role: z.string().trim().max(200).optional(),
    }),
  },
  kubernetes: {
    title: "Kubernetes",
    shape: "requests",
    ways: ["program"],
    settings: z.object({
      url: main(z.url({ protocol: /^https$/ }).max(500)).describe("The address of the API server."),
      token: main(Source).describe("The token of a service account."),
      namespace: z.string().trim().max(63).default("default"),
      ca,
    }),
  },
  "aws-iam": {
    title: "AWS",
    shape: "requests",
    ways: ["program"],
    settings: z.object({
      region: main(word).default("us-east-1"),
      keyId: main(Source),
      secretKey: main(Source),
      sessionToken: Source.optional(),
    }),
  },
  "azure-cli": {
    title: "Azure",
    shape: "requests",
    ways: ["program"],
    settings: z.object({
      tenant: main(z.uuid()),
      clientId: main(z.union([z.uuid(), Source])),
      clientSecret: main(Source),
      subscription: main(z.uuid().optional()),
    }),
  },
  "gcp-service-account": {
    title: "Google Cloud",
    shape: "requests",
    ways: ["program"],
    settings: z.object({ project: main(word), key: main(Source).describe("The key file of a service account.") }),
  },
  windows: {
    title: "Windows",
    shape: "screen",
    ways: ["browser"],
    settings: z.object({ host, port: port(3389), username: user, password }),
  },
  "windows-ad": {
    title: "Windows with Active Directory",
    shape: "screen",
    ways: ["browser"],
    settings: z.object({
      host,
      port: port(3389),
      domain: main(z.string().trim().min(1).max(255)).describe("Such as corp.example.com."),
      username: user,
      password,
    }),
  },
} as const satisfies Record<string, Facts>;
export type AccountKind = keyof typeof accountKinds;
export type AccountSettings<K extends AccountKind> = z.output<(typeof accountKinds)[K]["settings"]>;
export const accountKindNames = Object.keys(accountKinds) as [AccountKind, ...AccountKind[]];
const kind = z.enum(accountKindNames);
const settings = z.record(z.string(), z.unknown());

/**
 * `*` stands for anything except what makes one command into two. In a
 * statement it stands for anything, because each statement is looked at alone.
 */
const commands = z.array(z.string().trim().min(1).max(500)).max(200).default([]);
const rules = {
  minutes: main(z.number().int().min(1).max(1440)).default(60).describe("The longest that a session lasts."),
  idle: z.number().int().min(1).max(1440).default(15).describe("Minutes without anything, after which it ends."),
  needsReason: main(z.boolean()).default(false).describe("Whoever starts one has to say why."),
  change: main(z.enum(["after", "never"]))
    .default("never")
    .describe("after: the credential is changed when a session ends."),
  show: z
    .boolean()
    .default(false)
    .describe("People may see the credential during a session. It is changed when the session ends."),
  agents: z.boolean().default(false).describe("Agents may start sessions for their people."),
  only: commands.describe("Commands that pass, such as SELECT * or systemctl status *. Empty lets all pass."),
  never: commands.describe("Commands that never pass, such as DROP *."),
  keepDays: z.number().int().min(1).max(3650).default(90).describe("How long recordings are kept."),
  largest: z
    .number()
    .int()
    .min(1)
    .max(10_240)
    .default(1024)
    .describe("MB. A session ends when its recording is that large, because nothing passes without being recorded."),
};
export const AccountRules = z.object(rules);
export type AccountRules = z.output<typeof AccountRules>;
export const AccountTemplate = z.object({
  id,
  name,
  ...rules,
  accounts: z.number().describe("How many use it."),
  createdAt: when,
});

export const accountHealth = ["works", "broken", "unknown"] as const;
export const Account = z.object({
  id,
  name: slug,
  description: z.string(),
  kind,
  environment: slug,
  path: z.string(),
  settings,
  gateway: z.object({ id, name: z.string() }).nullable(),
  template: AccountTemplate.omit({ accounts: true, createdAt: true }),
  user: z.string().nullable().describe("Who one is there. Null when the name is a secret too."),
  mayStart: z.boolean(),
  mayManage: z.boolean(),
  running: z.number().describe("Sessions that run now."),
  health: z.enum(accountHealth).describe("Whether the credential opened it when it was last tried."),
  problem: z.string().nullable(),
  checkedAt: when.nullable(),
  /** What makes a new credential after a session. */
  changes: z
    .enum(["rotation", "lease", "nothing"])
    .describe("lease: every session has a credential of its own. nothing: nobody can change it from here."),
  changedAt: when.nullable().describe("When the credential was last changed."),
  exposed: z.number().describe("How many people have seen the credential since it was last changed."),
  usedAt: when.nullable(),
  createdAt: when,
});

export const accountSessionStates = ["active", "ended"] as const;
export const accountSessionEnds = ["closed", "stopped", "time", "idle", "full", "rights", "changed", "failed"] as const;
export type AccountSessionEnd = (typeof accountSessionEnds)[number];
export const AccountSession = z.object({
  id,
  account: z.object({ id: id.nullable(), name: z.string(), kind, title: z.string() }),
  environment: z.string(),
  path: z.string(),
  who: z.object({ kind: z.string(), id: z.string(), name: z.string() }),
  mine: z.boolean(),
  reason: z.string().nullable(),
  state: z.enum(accountSessionStates),
  shown: z.boolean().describe("The credential was shown to them."),
  streams: z.number().describe("How many connections it had."),
  bytes: z.number(),
  commands: z.number(),
  refused: z.number().describe("Commands that did not pass."),
  startedAt: when,
  endsAt: when,
  endedAt: when.nullable(),
  ended: z
    .object({
      why: z
        .enum(accountSessionEnds)
        .describe(
          "closed: by them. stopped: by somebody else. full: the recording was. rights: they lost them. changed: the account was. failed: it could not be recorded any more.",
        ),
      by: z.string().nullable(),
    })
    .nullable(),
  credential: z
    .enum(["none", "changing", "changed", "failed"])
    .describe("What happened with the credential after the session."),
  keepUntil: when.nullable(),
  recorded: z.boolean().describe("The recording is still there."),
});

/** `in`: from the person. `out` and `error`: from the other side. */
export const frameKinds = [
  "open",
  "close",
  "in",
  "out",
  "error",
  "size",
  "command",
  "refused",
  "answer",
  "request",
  "screen",
] as const;
export type FrameKind = (typeof frameKinds)[number];
export const Frame = z.object({
  at: z.number().describe("Milliseconds since the session began."),
  stream: z.number().describe("Which connection of the session."),
  kind: z.enum(frameKinds),
  data: z.string().describe("In base64."),
});
export type Frame = z.infer<typeof Frame>;

const base = "/v1/projects/{project}";
const account = `${base}/accounts/{account}` as const;
const session = `${base}/sessions/{session}` as const;
const template = `${base}/account-templates/{template}` as const;
const manage = { access: "sessions.manage", agent: "never" } as const;
const body = {
  description: z.string().trim().max(500).default(""),
  settings: main(settings),
  gateway: id.nullable().default(null).describe("The gateway of a private network that leads there."),
  template: id.optional().describe("Leave it out for the usual one."),
};

export const accounts = {
  list: get(`${base}/accounts`, {
    summary: "Servers, databases and clouds that one can sign in to without seeing the credential",
    access: "project.read",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(Account) }),
  }),
  get: get(account, {
    summary: "One account",
    access: "project.read",
    agent: "read",
    quiet: true,
    response: Account,
  }),
  create: post(`${base}/accounts`, {
    summary: "Add an account. It is tried first, and stored only when it works",
    ...manage,
    status: 201,
    body: z.object({
      name: main(slug),
      kind: main(kind),
      environment: main(slug),
      path: path.default("/"),
      ...body,
    }),
    response: Account,
  }),
  update: patch(account, {
    summary: "Change an account. A new place or credential ends its sessions",
    ...manage,
    body: z.object({ name: slug, ...body }).partial(),
    response: Account,
  }),
  check: post(`${account}/check`, {
    summary: "Try whether the credential still opens it",
    access: "sessions.manage",
    agent: "write",
    response: Account,
  }),
  delete: del(account, {
    summary: "Remove an account and end its sessions. The recordings stay",
    ...manage,
    response: done,
  }),
};

export const accountTemplates = {
  list: get(`${base}/account-templates`, {
    summary: "What sessions may do and how long they last",
    access: "project.read",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(AccountTemplate) }),
  }),
  create: post(`${base}/account-templates`, {
    summary: "Make a template for sessions",
    ...manage,
    status: 201,
    body: z.object({ name: main(name), ...rules }),
    response: AccountTemplate,
  }),
  update: patch(template, {
    summary: "Change a template. It counts for sessions that start from then on",
    ...manage,
    body: z.object({ name, ...rules }).partial(),
    response: AccountTemplate,
  }),
  delete: del(template, { summary: "Delete a template that no account uses", ...manage, response: done }),
};

export const accountSessions = {
  list: get(`${base}/sessions`, {
    summary: "Recorded sessions, newest first: mine, or all for whoever may see them",
    access: "project.read",
    agent: "never",
    quiet: true,
    query: {
      ...paging,
      state: z.enum(["all", ...accountSessionStates]).default("all"),
      account: id.optional(),
      search: z.string().trim().max(200).optional().describe("In the names of accounts and people, and the reason."),
    },
    response: page(AccountSession),
  }),
  get: get(session, {
    summary: "One recorded session",
    access: "project.read",
    agent: "read",
    quiet: true,
    response: AccountSession,
  }),
  start: post(`${account}/sessions`, {
    summary: "Start a recorded session with an account",
    access: "project.read",
    agent: "write",
    status: 201,
    body: z.object({ reason: main(z.string().trim().max(1000).optional()) }),
    response: z.object({
      session: AccountSession,
      token: secret(z.string()).describe("Opens connections of this session, and nothing else."),
    }),
  }),
  run: post(`${session}/run`, {
    summary: "Run one command or statement in a session and wait for its answer",
    access: "project.read",
    agent: "write",
    slow: true,
    body: z.object({ command: main(z.string().min(1).max(100_000)) }),
    response: z.object({
      output: z.string().describe("What it said, or a table as tab-separated lines. Cut after 100,000 characters."),
      code: z.number().nullable().describe("How a command of a shell ended. 0 is good."),
      more: z.boolean().describe("There was more than fits."),
    }),
  }),
  end: post(`${session}/end`, {
    summary: "End a session. Whoever is connected is cut off within two seconds",
    access: "project.read",
    agent: "write",
    response: AccountSession,
  }),
  credential: post(`${session}/credential`, {
    summary: "Show the credential of an account during a session. It is changed when the session ends",
    access: "project.read",
    agent: "never",
    sensitive: true,
    response: z.object({ fields: z.record(z.string(), z.object({ value: secret(z.string()), secret: z.boolean() })) }),
  }),
  recording: get(`${session}/recording`, {
    summary: "What happened in a session, in order. While it runs, ask again for what came since",
    access: "project.read",
    agent: "never",
    query: {
      after: z.coerce.number().int().min(0).default(0).describe("The number of the last part that you have."),
      live: z.stringbool().default(false).describe("Only for the audit log: whether somebody watches as it happens."),
    },
    response: z.object({
      frames: z.array(Frame),
      last: z.number().describe("The number of the last part in this answer."),
      over: z.boolean().describe("Nothing comes after this."),
    }),
  }),
};

/** Connections whose other side can say who has an account there. */
export const accountSearchKinds = [
  "ldap",
  "postgresql",
  "mysql",
  "mssql",
  "oracle",
  "mongodb",
  "ssh",
] as const satisfies ConnectionKind[];
export type AccountSearchKind = (typeof accountSearchKinds)[number];
export const FoundAccount = z.object({
  id,
  name: z.string(),
  about: z.string().describe("Where it stands, such as CN=Users,DC=corp."),
  strong: z.boolean().describe("It can do more than others, such as an administrator."),
  enabled: z.boolean(),
  service: z.boolean().describe("A program seems to use it."),
  changedAt: when.nullable().describe("When its password was last changed."),
  usedAt: when.nullable(),
  account: z.object({ id, name: z.string() }).nullable().describe("The account here that it is."),
  firstSeenAt: when,
  goneAt: when.nullable(),
});
const search = `${base}/account-searches/{search}` as const;
export const AccountSearch = z.object({
  id,
  name,
  connection: z.object({ id, kind: z.string(), name: z.string() }),
  days: z.number(),
  state: z.enum(["new", "looking", "done", "failing"]),
  problem: z.string().nullable(),
  found: z.number(),
  strong: z.number(),
  lastLookAt: when.nullable(),
  createdAt: when,
});
export const accountSearches = {
  list: get(`${base}/account-searches`, {
    summary: "Where accounts are searched",
    access: "sessions.manage",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(AccountSearch) }),
  }),
  create: post(`${base}/account-searches`, {
    summary: "Find the accounts of a directory, a database or a server, now and every few days",
    ...manage,
    status: 201,
    body: z.object({
      name: main(name),
      connection: main(id),
      days: z.number().int().min(1).max(365).default(1).describe("How many days between two searches."),
    }),
    response: AccountSearch,
  }),
  run: post(`${search}/run`, {
    summary: "Search now",
    access: "sessions.manage",
    agent: "write",
    response: AccountSearch,
  }),
  found: get(`${search}/found`, {
    summary: "Accounts that were found",
    access: "sessions.manage",
    agent: "read",
    quiet: true,
    query: { ...paging, search: z.string().trim().max(200).optional(), strong: z.stringbool().default(false) },
    response: page(FoundAccount),
  }),
  delete: del(search, { summary: "Stop searching, and forget what was found", ...manage, response: done }),
};
