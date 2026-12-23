import { z } from "zod";
import type { ConnectionKind } from "./connections";
import { del, done, get, id, main, patch, picked, post, secret, slug, when } from "./route";

const text = z.string().trim().min(1).max(500);
const pick = picked(text);
const list = z.array(text).max(100);
const some = list.min(1);
const rights = main(
  z
    .enum(["read", "write", "own"])
    .default("read")
    .describe("`own` leaves it to the statements that you write yourself."),
);
const statements = z.string().trim().max(20_000).meta({ "x-lines": true });
/** Statements of one's own, for databases that speak SQL. */
const own = {
  create: statements
    .optional()
    .describe("One in each line that ends with a semicolon. {{name}}, {{password}} and {{until}} are filled in."),
  remove: statements.optional().describe("What takes it away again. Empty means our usual way."),
};
const needCreate = (settings: { rights: string; create?: string | undefined }) =>
  settings.rights !== "own" || !!settings.create;
const wantsCreate = { path: ["create"], message: "Write the statements that make the user." };
const sql = <T extends z.ZodRawShape>(shape: T) =>
  z.object({ ...shape, rights, ...own }).refine((settings) => needCreate(settings as never), wantsCreate);
const region = z
  .string()
  .regex(/^[a-z]{2}(-[a-z]+)+-\d$/, "Such as eu-central-1.")
  .optional()
  .describe("Empty means the region of the connection.");
const json = z
  .string()
  .max(20_000)
  .refine((value) => {
    try {
      return typeof JSON.parse(value) === "object";
    } catch {
      return false;
    }
  }, "It has to be JSON.")
  .meta({ "x-lines": true });

export type DynamicFacts = {
  title: string;
  /** Empty when nobody else is asked. */
  connection: ConnectionKind[];
  settings: z.ZodObject;
  /** What whoever leases it gets, in the order in which it is shown. */
  fields: readonly string[];
  /** Fields that are no secret, such as a host name. */
  open?: readonly string[];
  /** The end can be moved later. */
  renews: boolean | ((settings: any) => boolean);
  /**
   * What ending a lease early does. `now`: the credential stops working.
   * `itself`: the service has no way to take it back, so it works until its end.
   */
  ends: "now" | "itself" | ((settings: any) => "now" | "itself");
  /** The longest that the service allows, in seconds. */
  longest?: number;
  shortest?: number;
};
const database = ["url", "username", "password", "host", "port", "database"] as const;
const place = ["host", "port", "database", "username"] as const;

/** Everything that credentials can be made at, for a short time and for one user of them. */
export const dynamicKinds = {
  postgresql: {
    title: "PostgreSQL",
    connection: ["postgresql"],
    settings: sql({
      database: main(picked(text.optional())).describe("Empty means the database of the connection."),
      schema: main(picked(text.default("public"))),
    }),
    fields: database,
    open: place,
    renews: true,
    ends: "now",
  },
  mysql: {
    title: "MySQL, MariaDB",
    connection: ["mysql"],
    settings: sql({ database: pick }),
    fields: database,
    open: place,
    renews: true,
    ends: "now",
  },
  mssql: {
    title: "SQL Server",
    connection: ["mssql"],
    settings: sql({ database: pick, schema: text.default("dbo") }),
    fields: database,
    open: place,
    renews: true,
    ends: "now",
  },
  "azure-sql-database": {
    title: "Azure SQL Database",
    connection: ["mssql"],
    settings: sql({
      database: main(text.optional()).describe("Empty means the database of the connection."),
      schema: text.default("dbo"),
    }),
    fields: database,
    open: place,
    renews: true,
    ends: "now",
  },
  oracle: {
    title: "Oracle Database",
    connection: ["oracle"],
    settings: sql({ schema: pick.describe("The user that owns the tables.") }),
    fields: ["url", "username", "password", "host", "port", "service"],
    open: ["host", "port", "service", "username"],
    renews: true,
    ends: "now",
  },
  clickhouse: {
    title: "ClickHouse",
    connection: ["clickhouse"],
    settings: sql({ database: main(picked(text.default("default"))) }),
    fields: ["url", "username", "password", "database"],
    open: ["url", "username", "database"],
    renews: true,
    ends: "now",
  },
  cassandra: {
    title: "Cassandra",
    connection: ["cassandra"],
    settings: sql({ keyspace: pick }),
    fields: ["hosts", "username", "password", "keyspace"],
    open: ["hosts", "username", "keyspace"],
    renews: true,
    ends: "now",
  },
  vertica: {
    title: "Vertica",
    connection: ["vertica"],
    settings: sql({ schema: main(text.default("public")) }),
    fields: database,
    open: place,
    renews: true,
    ends: "now",
  },
  "sap-ase": {
    title: "SAP ASE",
    connection: ["sap-ase"],
    settings: z
      .object({
        database: text,
        group: main(text.default("public")).describe("A group of the database that has the rights."),
        ...own,
      })
      .strip(),
    fields: ["username", "password", "host", "port", "database"],
    open: place,
    renews: true,
    ends: "now",
  },
  "sap-hana": {
    title: "SAP HANA",
    connection: ["sap-hana"],
    settings: sql({ schema: text }),
    fields: ["username", "password", "host", "port", "schema"],
    open: ["host", "port", "username", "schema"],
    renews: true,
    ends: "now",
  },
  snowflake: {
    title: "Snowflake",
    connection: ["snowflake"],
    settings: z.object({
      role: pick.describe("The role that the user gets."),
      warehouse: main(picked(text.optional())),
      ...own,
      create: own.create.describe(
        "One in each line that ends with a semicolon. {{name}}, {{publicKey}}, {{password}} and {{until}} are filled in.",
      ),
    }),
    fields: ["account", "username", "privateKey", "role"],
    open: ["account", "username", "role"],
    renews: true,
    ends: "now",
  },
  "mongo-db": {
    title: "MongoDB",
    connection: ["mongodb"],
    settings: z
      .object({
        database: pick,
        rights,
        roles: list.default([]).describe("For rights of your own. One in each line, such as read@shop."),
      })
      .refine(({ rights, roles }) => rights !== "own" || roles.length > 0, {
        path: ["roles"],
        message: "Name at least one role.",
      }),
    fields: ["url", "username", "password", "database"],
    open: ["username", "database"],
    renews: true,
    ends: "now",
  },
  "mongo-atlas": {
    title: "MongoDB Atlas",
    connection: ["mongodb-atlas"],
    settings: z
      .object({
        project: pick,
        database: text,
        rights,
        roles: list.default([]).describe("For rights of your own. One in each line, such as read@shop."),
        clusters: list.default([]).describe("Empty means every cluster of the project."),
      })
      .refine(({ rights, roles }) => rights !== "own" || roles.length > 0, {
        path: ["roles"],
        message: "Name at least one role.",
      }),
    fields: ["username", "password", "database"],
    open: ["username", "database"],
    renews: true,
    ends: "now",
    longest: 7 * 86_400,
  },
  redis: {
    title: "Redis",
    connection: ["redis"],
    settings: z
      .object({
        rights,
        keys: main(text.default("*")).describe("A pattern, such as cache:*"),
        rule: main(text.optional()).describe("For rights of your own, such as ~cache:* +@read -keys"),
      })
      .refine(({ rights, rule }) => rights !== "own" || !!rule, { path: ["rule"], message: "Write the rule." }),
    fields: ["url", "username", "password", "host", "port"],
    open: ["host", "port", "username"],
    renews: true,
    ends: "now",
  },
  "aws-elasticache": {
    title: "AWS ElastiCache",
    connection: ["aws"],
    settings: z.object({
      region,
      group: pick.describe("The user group of the cache."),
      rule: main(text.default("on ~* -@all +@read")).describe("The access string of the user."),
      engine: z.enum(["redis", "valkey"]).default("valkey"),
    }),
    fields: ["username", "password"],
    open: ["username"],
    renews: true,
    ends: "now",
  },
  "aws-memorydb": {
    title: "AWS MemoryDB",
    connection: ["aws"],
    settings: z.object({
      region,
      acl: pick.describe("The access control list of the cluster."),
      rule: main(text.default("on ~* &* -@all +@read")).describe("The access string of the user."),
    }),
    fields: ["username", "password"],
    open: ["username"],
    renews: true,
    ends: "now",
  },
  couchbase: {
    title: "Couchbase",
    connection: ["couchbase"],
    settings: z
      .object({
        bucket: main(picked(text.default("*"))),
        rights,
        roles: list.default([]).describe("For rights of your own. One in each line, such as query_select[shop]"),
      })
      .refine(({ rights, roles }) => rights !== "own" || roles.length > 0, {
        path: ["roles"],
        message: "Name at least one role.",
      }),
    fields: ["username", "password"],
    open: ["username"],
    renews: true,
    ends: "now",
  },
  "elastic-search": {
    title: "Elasticsearch",
    connection: ["elasticsearch"],
    settings: z
      .object({
        indices: main(list.default(["*"])).describe("Names or patterns, one in each line."),
        rights,
        roles: list.default([]).describe("For rights of your own: roles that exist."),
      })
      .refine(({ rights, roles }) => rights !== "own" || roles.length > 0, {
        path: ["roles"],
        message: "Name at least one role.",
      }),
    fields: ["url", "username", "password"],
    open: ["url", "username"],
    renews: true,
    ends: "now",
  },
  kafka: {
    title: "Kafka",
    connection: ["kafka"],
    settings: z.object({
      topics: main(some).describe("One in each line. A star at the end means every topic that begins like this."),
      rights: main(z.enum(["read", "write", "both"]).default("read")),
      groups: main(list.default(["*"])).describe("Consumer groups that a reader may use."),
    }),
    fields: ["brokers", "username", "password", "mechanism"],
    open: ["brokers", "username", "mechanism"],
    renews: true,
    ends: "now",
  },
  "rabbit-mq": {
    title: "RabbitMQ",
    connection: ["rabbitmq"],
    settings: z.object({
      vhost: main(picked(text.default("/"))),
      read: main(z.string().max(500).default(".*")).describe("A pattern of names. Empty means none."),
      write: main(z.string().max(500).default("")).describe("A pattern of names. Empty means none."),
      configure: z.string().max(500).default("").describe("A pattern of names. Empty means none."),
      tags: list.default([]),
    }),
    fields: ["username", "password", "vhost"],
    open: ["username", "vhost"],
    renews: true,
    ends: "now",
  },
  milvus: {
    title: "Milvus",
    connection: ["milvus"],
    settings: z.object({ roles: picked(some).describe("Roles that exist, one in each line.") }),
    fields: ["url", "username", "password", "token"],
    open: ["url", "username"],
    renews: true,
    ends: "now",
  },
  "aws-iam": {
    title: "AWS IAM",
    connection: ["aws"],
    settings: z
      .object({
        gives: main(
          z
            .enum(["user", "session"])
            .default("user")
            .describe("`session` takes on a role. It is there at once and cannot be ended early."),
        ),
        role: main(text.optional()).describe("For a session: the ARN of the role."),
        policies: main(picked(list.default([]))).describe("ARNs of policies, one in each line."),
        policy: main(json.optional()).describe("A policy of your own, as JSON."),
        groups: list.default([]),
        boundary: text.optional().describe("The ARN of a permissions boundary."),
        path: z
          .string()
          .regex(/^\/([\w+=,.@-]+\/)*$/, "Starts and ends with a slash.")
          .default("/"),
      })
      .refine(({ gives, role }) => gives !== "session" || !!role, { path: ["role"], message: "Name the role." })
      .refine(({ gives, policies, policy, groups }) => gives !== "user" || policies.length || policy || groups.length, {
        path: ["policies"],
        message: "Name a policy or a group. Without one the user may do nothing.",
      }),
    fields: ["accessKeyId", "secretAccessKey", "sessionToken"],
    open: ["accessKeyId"],
    renews: ({ gives }) => gives === "user",
    ends: ({ gives }) => (gives === "user" ? "now" : "itself"),
  },
  "azure-entra-id": {
    title: "Microsoft Entra ID",
    connection: ["azure"],
    settings: z.object({ app: pick.describe("The application that gets a client secret for this time.") }),
    fields: ["tenantId", "clientId", "clientSecret"],
    open: ["tenantId", "clientId"],
    renews: false,
    ends: "now",
  },
  "gcp-iam": {
    title: "Google Cloud IAM",
    connection: ["google-cloud"],
    settings: z.object({
      account: pick.describe("The address of a service account."),
      gives: main(
        z
          .enum(["token", "key"])
          .default("token")
          .describe("A token works for an hour at most and cannot be ended early. A key can."),
      ),
      scopes: list.default(["https://www.googleapis.com/auth/cloud-platform"]),
    }),
    fields: ["account", "token", "key"],
    open: ["account"],
    renews: false,
    ends: ({ gives }) => (gives === "key" ? "now" : "itself"),
  },
  github: {
    title: "GitHub",
    connection: ["github-app"],
    settings: z.object({
      repositories: main(picked(list.default([]))).describe(
        "Their names, one in each line. Empty means all of the app.",
      ),
      permissions: main(
        z.record(z.string().max(60), z.enum(["read", "write", "admin"])).default({ contents: "read" }),
      ).describe("One in each line, such as contents: read"),
    }),
    fields: ["token"],
    renews: false,
    ends: "now",
    shortest: 3600,
    longest: 3600,
  },
  kubernetes: {
    title: "Kubernetes",
    connection: ["kubernetes"],
    settings: z
      .object({
        namespace: pick,
        account: main(picked(text.optional())).describe(
          "A service account that exists. Empty makes one for this time.",
        ),
        role: main(text.optional()).describe("For a new one: Role/name or ClusterRole/name."),
        audiences: list.default([]),
      })
      .refine(({ account, role }) => !account !== !role, {
        path: ["account"],
        message: "Name a service account, or a role for a new one.",
      }),
    fields: ["url", "namespace", "account", "token", "ca"],
    open: ["url", "namespace", "account", "ca"],
    renews: false,
    ends: "now",
    shortest: 600,
  },
  ldap: {
    title: "LDAP, Active Directory",
    connection: ["ldap"],
    settings: z.object({
      type: main(z.enum(["openldap", "active-directory"]).default("openldap")),
      base: text.describe("Where the entry is made, such as ou=people,dc=example,dc=com"),
      groups: main(list.default([])).describe("Distinguished names of groups it joins, one in each line."),
      attributes: z
        .record(z.string().regex(/^[\w-]{1,100}$/), z.string().max(1000))
        .default({})
        .describe("More attributes, one in each line, such as mail: x@example.com"),
    }),
    fields: ["url", "dn", "username", "password"],
    open: ["url", "dn", "username"],
    renews: true,
    ends: "now",
  },
  ssh: {
    title: "SSH",
    connection: [],
    settings: z.object({
      users: some.describe("Names that may sign in on the servers, one in each line."),
      terminal: z.boolean().default(true),
      forwarding: z.boolean().default(false).describe("Allow port, agent and X11 forwarding."),
      networks: list.default([]).describe("Only from these networks. Empty means from everywhere."),
      key: secret(z.string().max(5000).optional()).describe("A signing key of your own. Empty makes one."),
    }),
    fields: ["privateKey", "certificate", "publicKey", "users"],
    open: ["certificate", "publicKey", "users"],
    renews: false,
    ends: "itself",
  },
  totp: {
    title: "One-time codes",
    connection: [],
    settings: z.object({
      seed: secret(z.string().trim().min(8).max(1000)).describe("The setup key, or the whole otpauth:// address."),
      digits: z.enum(["6", "8"]).default("6"),
      period: z.coerce.number().int().min(10).max(300).default(30),
      algorithm: z.enum(["SHA1", "SHA256", "SHA512"]).default("SHA1"),
    }),
    fields: ["code"],
    renews: false,
    ends: "itself",
  },
  tailscale: {
    title: "Tailscale",
    connection: ["tailscale"],
    settings: z.object({
      tags: some.describe("One in each line, such as tag:ci"),
      reusable: z.boolean().default(false),
      ephemeral: z.boolean().default(true).describe("The device disappears when it goes offline."),
      preauthorized: z.boolean().default(true),
    }),
    fields: ["authKey"],
    renews: false,
    ends: "now",
    longest: 90 * 86_400,
  },
  neon: {
    title: "Neon",
    connection: ["neon"],
    settings: sql({
      project: pick,
      branch: main(picked(text.optional())).describe("Empty means the default branch."),
      database: picked(text.default("neondb")),
      schema: text.default("public"),
      copy: main(z.boolean().default(false)).describe("Each lease gets a copy of the branch for itself."),
    }),
    fields: database,
    open: place,
    renews: true,
    ends: "now",
  },
  planetscale: {
    title: "PlanetScale",
    connection: ["planetscale"],
    settings: z.object({
      database: pick,
      branch: main(picked(text.default("main"))),
      role: main(z.enum(["reader", "writer", "readwriter", "admin"]).default("reader")),
    }),
    fields: ["url", "host", "username", "password", "database"],
    open: ["host", "username", "database"],
    renews: false,
    ends: "now",
  },
  openrouter: {
    title: "OpenRouter",
    connection: ["openrouter"],
    settings: z.object({
      limit: main(z.coerce.number().positive().max(100_000).optional()).describe(
        "The most it may spend, in US dollars.",
      ),
    }),
    fields: ["apiKey"],
    renews: false,
    ends: "now",
  },
  oauth2: {
    title: "OAuth 2.0",
    connection: ["oauth2"],
    settings: z.object({ scopes: main(list.default([])), audience: text.optional(), resource: text.optional() }),
    fields: ["accessToken"],
    renews: false,
    ends: "now",
  },
  "ibm-api-connect": {
    title: "IBM API Connect",
    connection: ["ibm-api-connect"],
    settings: z.object({ organization: text, catalog: text, consumer: text, app: text }),
    fields: ["clientId", "clientSecret"],
    open: ["clientId"],
    renews: true,
    ends: "now",
  },
} satisfies Record<string, DynamicFacts>;
/** What holds for these settings, where it depends on them. */
export const dynamicFacts = (kind: DynamicKind, settings: unknown) => {
  const facts: DynamicFacts = dynamicKinds[kind];
  const { renews, ends } = facts;
  return {
    ...facts,
    renews: typeof renews === "function" ? renews(settings) : renews,
    ends: typeof ends === "function" ? ends(settings) : ends,
  };
};
export type DynamicKind = keyof typeof dynamicKinds;
export type DynamicSettings<K extends DynamicKind> = z.output<(typeof dynamicKinds)[K]["settings"]>;
export const dynamicKindNames = Object.keys(dynamicKinds) as [DynamicKind, ...DynamicKind[]];

const kind = z.enum(dynamicKindNames);
const settings = z.record(z.string().max(60), z.unknown());
const seconds = z
  .number()
  .int()
  .min(60)
  .max(365 * 86_400);
const times = {
  usual: seconds
    .optional()
    .describe("How many seconds a lease lasts when nobody says otherwise. An hour, or the longest when that is less."),
  longest: seconds
    .optional()
    .describe("The most seconds that a lease may reach, renewals included. A day, or what the service allows."),
};
export const leaseStates = ["issuing", "active", "ending", "ended", "failed"] as const;
export type LeaseState = (typeof leaseStates)[number];

export const DynamicSecret = z.object({
  id,
  name: z.string(),
  kind,
  connection: z.object({ id, name: z.string() }).nullable(),
  environment: slug,
  path: z.string(),
  settings,
  hasSecret: z.boolean(),
  /** For SSH: what the servers have to trust. */
  publicKey: z.string().nullable(),
  usual: z.number(),
  longest: z.number(),
  fields: z.array(z.string()),
  renews: z.boolean(),
  ends: z.enum(["now", "itself"]),
  active: z.number().describe("Leases that are in use."),
  createdAt: when,
});
export const Lease = z.object({
  id,
  dynamic: z.object({ id: id.nullable(), name: z.string(), kind }),
  environment: slug,
  path: z.string(),
  /** What the credential is called at the other side. */
  name: z.string(),
  holder: z.object({ kind: z.string(), id: z.string(), name: z.string() }),
  state: z.enum(leaseStates),
  problem: z.string().nullable(),
  renews: z.boolean(),
  createdAt: when,
  expiresAt: when,
  latest: when.describe("It cannot be renewed beyond this."),
  endedAt: when.nullable(),
});
const field = z.object({ value: secret(z.string()), secret: z.boolean() });
export const Leased = Lease.extend({
  fields: z.record(z.string(), field).describe("The credential. It is shown now and never again."),
});
const base = "/v1/projects/{project}/dynamic";
const leases = "/v1/projects/{project}/leases";
const lasts = seconds.optional().describe("Seconds. Empty means the usual time of the dynamic secret.");
export const dynamic = {
  list: get(base, {
    summary: "Dynamic secrets of a project",
    access: "dynamic.read",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(DynamicSecret) }),
  }),
  create: post(base, {
    summary: "Make a dynamic secret. One credential is made and taken away again to see that it works",
    access: "dynamic.manage",
    agent: "write",
    slow: true,
    status: 201,
    body: z.object({
      name: slug,
      kind,
      connection: id.nullable().default(null),
      environment: slug,
      path: z.string().max(1000).default("/"),
      settings: secret(settings),
      ...times,
    }),
    response: DynamicSecret,
  }),
  get: get(`${base}/{dynamic}`, {
    summary: "One dynamic secret",
    access: "dynamic.read",
    agent: "read",
    quiet: true,
    response: DynamicSecret,
  }),
  update: patch(`${base}/{dynamic}`, {
    summary: "Change a dynamic secret. Leases that are in use keep what they have",
    access: "dynamic.manage",
    agent: "write",
    slow: true,
    body: z
      .object({
        name: slug,
        connection: id,
        settings: secret(settings),
        usual: seconds,
        longest: seconds,
      })
      .partial(),
    response: DynamicSecret,
  }),
  delete: del(`${base}/{dynamic}`, {
    summary: "Delete a dynamic secret and end every lease of it",
    access: "dynamic.manage",
    agent: "confirm",
    response: done,
  }),
  lease: post(`${base}/{dynamic}/leases`, {
    summary: "Get a credential of your own for a short time",
    access: "dynamic.lease",
    agent: "write",
    sensitive: true,
    slow: true,
    status: 201,
    body: z.object({ seconds: lasts }),
    response: Leased,
  }),
  leases: get(leases, {
    summary: "Leases of a project",
    access: "dynamic.read",
    agent: "read",
    quiet: true,
    query: {
      dynamic: z.string().max(100).optional(),
      all: z.stringbool().default(false).describe("Also those that have ended."),
    },
    response: z.object({ items: z.array(Lease) }),
  }),
  renew: post(`${leases}/{lease}/renew`, {
    summary: "Move the end of a lease",
    access: "dynamic.lease",
    agent: "write",
    slow: true,
    body: z.object({ seconds: lasts }),
    response: Lease,
  }),
  end: post(`${leases}/{lease}/end`, {
    summary: "End a lease now",
    access: "dynamic.lease",
    agent: "write",
    slow: true,
    body: z.object({
      forget: z
        .boolean()
        .default(false)
        .describe("Also when the other side cannot be reached. What was made there then stays there."),
    }),
    response: Lease,
  }),
  choices: post("/v1/projects/{project}/connections/{connection}/dynamic-choices", {
    summary: "What the other service has to choose from, for one field of a dynamic secret",
    access: "dynamic.manage",
    agent: "read",
    quiet: true,
    body: z.object({ kind, field: z.string().max(60), settings: settings.default({}) }),
    response: z.object({ items: z.array(z.object({ value: z.string(), label: z.string() })) }),
  }),
};
