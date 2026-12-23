import { z } from "zod";
import { del, done, get, id, main, name, ownMade, patch, pem, post, secret, when } from "./route";

const text = z.string().trim().min(1).max(500);
const token = secret(z.string().trim().min(1).max(5000));
const address = (usual: string) => z.url().default(usual);

const port = (usual: number) => z.coerce.number().int().min(1).max(65_535).default(usual);
/** A name or an address, without `https://` and without the port. */
const host = z
  .string()
  .trim()
  .regex(/^[^\s/:@]+$|^[0-9a-f:]+$/i, "Only the name or the address, such as db.example.com.");
const user = text;
const password = secret(z.string().min(1).max(5000));
const tls = {
  tls: z
    .enum(["verify", "trust", "off"])
    .default("verify")
    .describe("`trust` encrypts without looking at the certificate. `off` sends everything in the clear."),
  ca: pem.optional().describe("Only when the certificate is from an authority of your own."),
};
/** For services that are reached over HTTPS and often have a certificate of their own. */
const ownCa = { ca: tls.ca };
const hosts = z
  .array(
    z
      .string()
      .trim()
      .regex(/^[^\s/@]+$/),
  )
  .min(1)
  .max(20);

/** What an ACME account is: a key that was made here, and where the authority keeps it. */
const acmeAccount = {
  accountKey: ownMade(secret(z.string().max(5000).optional())),
  account: ownMade(z.string().max(1000).optional()),
};
const terms = z
  .boolean()
  .refine((yes) => yes, "Without this it signs nothing.")
  .describe("Whether you accept the terms of this authority.");
const contact = main(z.email().optional());

/** What each service needs to let us in. */
export const connectionSettings = {
  github: z.object({
    token: token.describe("A fine-grained token that may read and write secrets of the repositories."),
    url: address("https://api.github.com").describe("Only for GitHub Enterprise Server: https://host/api/v3"),
  }),
  "github-app": z.object({
    appId: text,
    installationId: text,
    privateKey: secret(pem),
    url: address("https://api.github.com"),
  }),
  aws: z.object({
    accessKeyId: text,
    secretAccessKey: token,
    role: main(text.optional().describe("The ARN of a role to take on after signing in.")),
    externalId: text.optional(),
    region: main(
      z
        .string()
        .regex(/^[a-z]{2}(-[a-z]+)+-\d$/)
        .default("us-east-1"),
    ),
    endpoint: z.url().optional().describe("Only for a stand-in of AWS."),
  }),
  "hashicorp-vault": z.object({
    url: z.url(),
    token: token.optional().describe("A token, or a role id and a secret id."),
    roleId: text.optional(),
    secretId: token.optional(),
    namespace: text.optional(),
  }),
  vercel: z.object({
    token,
    team: main(text.optional()).describe("The id of the team. Empty means your own account."),
  }),
  netlify: z.object({ token }),
  render: z.object({ apiKey: token }),
  railway: z.object({ token }),
  flyio: z.object({ token }),
  heroku: z.object({ token }),
  "digital-ocean": z.object({ token }),
  cloudflare: z.object({ account: text, token }),
  northflank: z.object({ token }),
  qovery: z.object({ token }),
  supabase: z.object({ token }),
  gitlab: z.object({ token, url: address("https://gitlab.com").describe("Only for a GitLab of your own.") }),
  bitbucket: z.object({
    email: text,
    token: token.describe("An API token that may read and change pipeline variables."),
  }),
  "azure-devops": z.object({
    organization: text,
    token: token.describe("A personal access token that may manage variable groups."),
  }),
  circleci: z.object({ token }),
  buildkite: z.object({ organization: text, token }),
  jenkins: z.object({ url: z.url(), user: text, token: token.describe("An API token of this user.") }),
  teamcity: z.object({ url: z.url(), token }),
  "travis-ci": z.object({ token }),
  "octopus-deploy": z.object({ url: z.url(), apiKey: token }),
  "terraform-cloud": z.object({
    token,
    url: address("https://app.terraform.io").describe("Only for Terraform Enterprise."),
  }),
  spacelift: z.object({
    account: z
      .string()
      .trim()
      .regex(/^[a-z0-9-]+$/i, "The first part of its address, such as acme in acme.app.spacelift.io."),
    keyId: text,
    keySecret: token,
  }),
  "trigger-dev": z.object({ token, url: address("https://api.trigger.dev") }),
  windmill: z.object({ token, workspace: text, url: address("https://app.windmill.dev") }),
  rundeck: z.object({ url: z.url(), token }),
  "laravel-forge": z.object({ organization: text, token }),
  checkly: z.object({ account: text, apiKey: token }),
  humanitec: z.object({ organization: text, token }),
  "hasura-cloud": z.object({ token: token.describe("A personal access token.") }),
  portainer: z.object({ url: z.url(), apiKey: token }),
  coolify: z.object({
    token: token.describe("It needs the rights to write and to read sensitive data."),
    url: address("https://app.coolify.io"),
  }),
  "cloud-66": z.object({ token }),
  azure: z.object({ tenantId: text, clientId: text, clientSecret: token }),
  "google-cloud": z.object({
    key: secret(z.string().min(1).max(20_000)).describe("The JSON key file of a service account."),
  }),
  "1password": z.object({ url: z.url().describe("The address of your 1Password Connect server."), token }),
  infisical: z.object({
    clientId: text,
    clientSecret: token.describe("Universal auth of a machine identity."),
    url: address("https://app.infisical.com"),
  }),
  databricks: z.object({
    url: z.url().describe("The address of the workspace."),
    clientId: text,
    clientSecret: token.describe("An OAuth secret of a service principal."),
  }),
  snowflake: z.object({
    account: z
      .string()
      .trim()
      .regex(/^[\w.-]+$/, "Such as acme-production."),
    token: token.describe("A programmatic access token."),
    role: main(text.optional()),
  }),
  oci: z.object({
    region: z.string().regex(/^[a-z]{2,3}(-[a-z]+)+-\d$/, "Such as eu-frankfurt-1."),
    tenancy: text,
    user: text,
    fingerprint: text,
    privateKey: secret(pem),
  }),
  ovh: z.object({
    region: z.string().regex(/^[a-z0-9-]+$/, "Such as eu-west-rbx."),
    okms: text.describe("The id of the KMS domain."),
    token: token.describe("A personal access token."),
  }),
  chef: z.object({
    url: z.url().describe("With the organisation: https://chef.example.com/organizations/acme"),
    user: text,
    privateKey: secret(pem),
    bagSecret: token.optional().describe("The shared secret that encrypts data bags."),
  }),
  daytona: z.object({ apiKey: token, url: address("https://app.daytona.io/api") }),
  devin: z.object({ organization: text, token }),
  ona: z.object({ token, url: address("https://app.gitpod.io/api") }),
  convex: z.object({
    url: z.url().describe("The address of the deployment, such as https://happy-otter-123.convex.cloud"),
    key: token.describe("A deploy key."),
  }),
  "convex-team": z.object({ token: token.describe("A team access token.") }),
  camunda: z.object({ clientId: text, clientSecret: token }),
  "keeper-password-manager": z.object({
    url: z.url().describe("Where Keeper Commander runs in service mode."),
    apiKey: token,
  }),
  zabbix: z.object({ url: z.url(), token }),
  doppler: z.object({ token: token.describe("A service account or personal token that may read the project.") }),
  postgresql: z.object({ host, port: port(5432), database: main(text.default("postgres")), user, password, ...tls }),
  mysql: z.object({ host, port: port(3306), user, password, ...tls }),
  mssql: z.object({ host, port: port(1433), database: main(text.default("master")), user, password, ...tls }),
  oracle: z.object({
    host,
    port: port(1521),
    service: text.describe("Such as FREEPDB1."),
    user,
    password,
    // Its driver cannot encrypt without looking at the certificate.
    tls: z.enum(["verify", "off"]).default("verify").describe("`off` sends everything in the clear."),
    ca: tls.ca,
  }),
  clickhouse: z.object({
    url: z.url().describe("Its HTTP address, such as https://ch.example.com:8443"),
    user,
    password,
    ...ownCa,
  }),
  cassandra: z.object({
    hosts: hosts.describe("One in each line. The port may follow, such as :9042."),
    datacenter: text.describe("Such as datacenter1."),
    user,
    password,
    ...tls,
  }),
  couchbase: z.object({
    url: z.url().describe("The address of its console, such as https://cb.example.com:18091"),
    user,
    password,
    ...ownCa,
  }),
  mongodb: z.object({
    hosts: hosts.describe("One in each line. For a name with SRV records, write that name alone and turn on SRV."),
    srv: z.boolean().default(false),
    user,
    password,
    authDatabase: text.default("admin"),
    ...tls,
  }),
  "mongodb-atlas": z.object({
    clientId: text,
    clientSecret: token.describe("A service account that may manage database users."),
  }),
  redis: z.object({ host, port: port(6379), user: text.default("default"), password, ...tls }),
  elasticsearch: z.object({ url: z.url(), user, password, ...ownCa }),
  kafka: z.object({
    brokers: hosts.describe("One in each line, with the port."),
    user,
    password,
    mechanism: z.enum(["SCRAM-SHA-512", "SCRAM-SHA-256", "PLAIN"]).default("SCRAM-SHA-512"),
    ...tls,
  }),
  rabbitmq: z.object({ url: z.url().describe("The address of its management page."), user, password, ...ownCa }),
  milvus: z.object({ url: z.url(), user: text.default("root"), password, ...ownCa }),
  vertica: z.object({ host, port: port(5433), database: text, user, password, ...tls }),
  "sap-ase": z.object({ host, port: port(5000), user, password: password.describe("At most 30 characters."), ...tls }),
  "sap-hana": z.object({ host, port: port(443), user, password, ...tls }),
  ldap: z.object({
    url: z.string().regex(/^ldaps?:\/\/[^\s/]+$/, "Starts with ldaps:// or ldap://"),
    bindDn: text,
    password,
    ...ownCa,
  }),
  kubernetes: z.object({
    url: z.url(),
    token: token.describe("The token of a service account."),
    ca: main(pem.optional()),
  }),
  ssh: z
    .object({
      host,
      port: port(22),
      user,
      password: password.optional(),
      privateKey: secret(pem).optional(),
      hostKey: text
        .optional()
        .describe("The fingerprint of the server, such as SHA256:… Empty means the one that it shows now."),
    })
    .refine((v) => !!v.password !== !!v.privateKey, {
      path: ["password"],
      message: "Give a password or a private key.",
    }),
  winrm: z.object({
    url: z.url().describe("Such as https://pc.example.com:5986"),
    user,
    password,
    ...ownCa,
  }),
  "hp-ilo": z.object({ url: z.url(), user, password, ...ownCa }),
  tailscale: z.object({
    clientId: text,
    clientSecret: token.describe("An OAuth client that may write auth keys."),
    tailnet: text.default("-"),
  }),
  neon: z.object({ apiKey: token }),
  planetscale: z.object({ organization: text, tokenId: text, token }),
  openrouter: z.object({ key: token.describe("A management key.") }),
  oauth2: z.object({
    tokenUrl: z.url(),
    revocationUrl: z.url().optional(),
    clientId: text,
    clientSecret: token,
    sends: z.enum(["header", "body"]).default("header").describe("Where the client secret goes."),
    ...ownCa,
  }),
  "ibm-api-connect": z.object({
    url: z.url().describe("The platform API, such as https://platform-api.example.com/api"),
    realm: text.describe("Such as provider/default-idp-2."),
    user,
    password,
    clientId: text,
    clientSecret: token,
    ...ownCa,
  }),
  auth0: z.object({ domain: host, clientId: text, clientSecret: token }),
  datadog: z.object({ site: host.default("datadoghq.com"), apiKey: token, applicationKey: token }),
  dbt: z.object({ url: address("https://cloud.getdbt.com"), account: text, token }),
  fireworks: z.object({ account: text, apiKey: token }),
  litellm: z.object({
    url: z.url(),
    key: token.describe("The master key or another key that may make keys."),
    ...ownCa,
  }),
  okta: z.object({
    domain: host.describe("Such as acme.okta.com."),
    token: token.describe("An API token that may manage apps."),
  }),
  "openai-admin": z.object({ key: token.describe("An admin key of the organisation.") }),
  salesforce: z.object({
    url: z.url().describe("Such as https://acme.my.salesforce.com"),
    clientId: text,
    clientSecret: token.describe("An external client app with the client credentials flow."),
  }),
  stripe: z.object({
    key: token.describe("A key that may write API keys."),
    account: text.optional().describe("Only for a connected account."),
  }),
  "lets-encrypt": z.object({
    terms,
    staging: z
      .boolean()
      .default(false)
      .describe("For trying out. Nobody trusts these certificates, and there is hardly a limit."),
    ...acmeAccount,
  }),
  acme: z.object({
    directory: z.url().describe("The address of its directory, such as https://ca.example.com/acme/directory"),
    email: contact.describe("Where the authority writes when something is wrong."),
    keyId: main(text.optional()).describe("Only when the authority lets nobody in without one."),
    macKey: main(token.optional()).describe("The secret that belongs to the key id."),
    terms,
    ca: main(ownCa.ca),
    ...acmeAccount,
  }),
  zerossl: z.object({
    apiKey: token.describe("From the page Developer at ZeroSSL."),
    terms,
    ...acmeAccount,
  }),
  godaddy: z.object({
    key: text,
    keySecret: token,
    customer: text.describe("Your customer number."),
    terms,
    ...acmeAccount,
  }),
  digicert: z.object({
    apiKey: token.describe("An API key of CertCentral."),
    url: z
      .enum(["https://www.digicert.com", "https://certcentral.digicert.eu"])
      .default("https://www.digicert.com")
      .describe("Where your account is: in the USA or in Europe."),
  }),
  sectigo: z.object({
    clientId: text,
    clientSecret: token.describe("An API client of Sectigo Certificate Manager."),
    instance: z.enum(["enterprise", "hard", "eu"]).default("enterprise"),
  }),
  venafi: z.object({
    apiKey: token,
    url: address("https://api.venafi.cloud").describe("https://api.venafi.eu for accounts in Europe."),
  }),
  f5: z.object({
    url: z.url().describe("The address where it is managed, such as https://bigip.example.com"),
    user,
    password,
    provider: text.default("tmos").describe("Where the user is known. Another name only when it asks LDAP or others."),
    ...ownCa,
  }),
  netscaler: z.object({
    url: z.url().describe("The address where it is managed (NSIP)."),
    user,
    password,
    ...ownCa,
  }),
  kemp: z.object({
    url: z.url().describe("The address where it is managed. Its API has to be turned on there."),
    apiKey: token,
    ...ownCa,
  }),
  imperva: z.object({ apiId: text, apiKey: token.describe("It needs the right to manage SSL certificates.") }),
  nutanix: z
    .object({
      url: z.url().describe("Such as https://prism.example.com:9440"),
      apiKey: token.optional().describe("Of a service account. Or give a user and a password."),
      user: main(text.optional()),
      password: main(password.optional()),
      ...ownCa,
    })
    .refine((v) => !!v.apiKey !== !!(v.user && v.password), {
      path: ["apiKey"],
      message: "Give an API key, or a user and a password.",
    }),
  "palo-alto": z.object({
    url: z.url().describe("The firewall or Panorama."),
    user: user.describe("Only the changes of this administrator are committed, so give it an account of its own."),
    password,
    ...ownCa,
  }),
} satisfies Record<string, z.ZodType>;

export type ConnectionKind = keyof typeof connectionSettings;
export type ConnectionSettings<K extends ConnectionKind> = z.output<(typeof connectionSettings)[K]>;
export const connectionKinds = Object.keys(connectionSettings) as [ConnectionKind, ...ConnectionKind[]];
/** What each service calls itself. */
export const connectionTitles: Record<ConnectionKind, string> = {
  github: "GitHub",
  "github-app": "GitHub App",
  aws: "AWS",
  "hashicorp-vault": "HashiCorp Vault",
  vercel: "Vercel",
  netlify: "Netlify",
  render: "Render",
  railway: "Railway",
  flyio: "Fly.io",
  heroku: "Heroku",
  "digital-ocean": "DigitalOcean",
  cloudflare: "Cloudflare",
  northflank: "Northflank",
  qovery: "Qovery",
  supabase: "Supabase",
  gitlab: "GitLab",
  bitbucket: "Bitbucket",
  "azure-devops": "Azure DevOps",
  circleci: "CircleCI",
  buildkite: "Buildkite",
  jenkins: "Jenkins",
  teamcity: "TeamCity",
  "travis-ci": "Travis CI",
  "octopus-deploy": "Octopus Deploy",
  "terraform-cloud": "HCP Terraform",
  spacelift: "Spacelift",
  "trigger-dev": "Trigger.dev",
  windmill: "Windmill",
  rundeck: "Rundeck",
  "laravel-forge": "Laravel Forge",
  checkly: "Checkly",
  humanitec: "Humanitec",
  "hasura-cloud": "Hasura Cloud",
  portainer: "Portainer",
  coolify: "Coolify",
  "cloud-66": "Cloud 66",
  "1password": "1Password",
  infisical: "Infisical",
  databricks: "Databricks",
  snowflake: "Snowflake",
  azure: "Microsoft Azure",
  "google-cloud": "Google Cloud",
  oci: "Oracle Cloud",
  ovh: "OVHcloud",
  chef: "Chef",
  daytona: "Daytona",
  devin: "Devin",
  ona: "Ona",
  convex: "Convex",
  "convex-team": "Convex, whole team",
  camunda: "Camunda",
  "keeper-password-manager": "Keeper",
  zabbix: "Zabbix",
  doppler: "Doppler",
  postgresql: "PostgreSQL",
  mysql: "MySQL, MariaDB",
  mssql: "SQL Server",
  oracle: "Oracle Database",
  clickhouse: "ClickHouse",
  cassandra: "Cassandra",
  couchbase: "Couchbase",
  mongodb: "MongoDB",
  "mongodb-atlas": "MongoDB Atlas",
  redis: "Redis",
  elasticsearch: "Elasticsearch",
  kafka: "Kafka",
  rabbitmq: "RabbitMQ",
  milvus: "Milvus",
  vertica: "Vertica",
  "sap-ase": "SAP ASE",
  "sap-hana": "SAP HANA",
  ldap: "LDAP, Active Directory",
  kubernetes: "Kubernetes",
  ssh: "A server over SSH",
  winrm: "Windows",
  "hp-ilo": "HPE iLO",
  tailscale: "Tailscale",
  neon: "Neon",
  planetscale: "PlanetScale",
  openrouter: "OpenRouter",
  oauth2: "OAuth 2.0",
  "ibm-api-connect": "IBM API Connect",
  auth0: "Auth0",
  datadog: "Datadog",
  dbt: "dbt",
  fireworks: "Fireworks AI",
  litellm: "LiteLLM",
  okta: "Okta",
  "openai-admin": "OpenAI",
  salesforce: "Salesforce",
  stripe: "Stripe",
  "lets-encrypt": "Let's Encrypt",
  acme: "ACME",
  zerossl: "ZeroSSL",
  godaddy: "GoDaddy",
  digicert: "DigiCert",
  sectigo: "Sectigo",
  venafi: "CyberArk Certificate Manager",
  f5: "F5 BIG-IP",
  netscaler: "NetScaler",
  kemp: "Kemp LoadMaster",
  imperva: "Imperva",
  nutanix: "Nutanix Prism Central",
  "palo-alto": "Palo Alto Networks",
};
const kind = z.enum(connectionKinds);
const settings = z.record(z.string().max(60), z.unknown());
const projects = z
  .array(id)
  .max(500)
  .nullable()
  .describe("The projects that may use it. Every project may when it is null.");

const gateway = id.nullable().describe("A gateway inside the network of the service. Null reaches it directly.");

export const ServiceConnection = z.object({
  id,
  kind,
  name: z.string(),
  settings,
  hasSecret: z.boolean(),
  projects,
  gateway: z.object({ id, name: z.string() }).nullable().describe("The way into a private network."),
  account: z.string().nullable().describe("Who the other service says we are."),
  checkedAt: when.nullable(),
  failingSince: when.nullable(),
  lastError: z.string().nullable(),
  uses: z.number().describe("How many syncs and other things need it."),
  createdAt: when,
});
export const connections = {
  list: get("/v1/connections", {
    summary: "Connections to other services",
    access: "connections.read",
    agent: "read",
    quiet: true,
    response: z.object({ items: z.array(ServiceConnection) }),
  }),
  create: post("/v1/connections", {
    summary: "Connect a service. The credential is tried first and stored only when it works",
    access: "connections.manage",
    agent: "never",
    status: 201,
    body: z.object({
      kind,
      name,
      settings: secret(settings),
      projects: projects.default(null),
      gateway: gateway.default(null),
    }),
    response: ServiceConnection,
  }),
  update: patch("/v1/connections/{connection}", {
    summary: "Change a connection. A new credential is tried first",
    access: "connections.manage",
    agent: "never",
    body: z.object({ name, settings: secret(settings), projects, gateway }).partial(),
    response: ServiceConnection,
  }),
  check: post("/v1/connections/{connection}/check", {
    summary: "Try the stored credential now",
    access: "connections.manage",
    agent: "write",
    response: ServiceConnection,
  }),
  delete: del("/v1/connections/{connection}", {
    summary: "Forget a connection. Refused while something uses it",
    access: "connections.manage",
    agent: "confirm",
    response: done,
  }),
  usable: get("/v1/projects/{project}/connections", {
    summary: "Connections that this project may use",
    access: "syncs.read",
    agent: "read",
    quiet: true,
    response: z.object({
      items: z.array(ServiceConnection.pick({ id: true, kind: true, name: true, account: true, failingSince: true })),
    }),
  }),
};
