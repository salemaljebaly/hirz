import { z } from "zod";
import { ApprovalStep } from "./approvals";
import { certificateServiceKinds } from "./certificate-services";
import { del, done, get, id, main, page, paging, patch, pem, post, secret, slug, when } from "./route";

/** The keys that a certificate can have. */
export const certificateKeys = {
  "ecdsa-p256": "ECDSA P-256",
  "ecdsa-p384": "ECDSA P-384",
  "rsa-2048": "RSA 2048",
  "rsa-3072": "RSA 3072",
  "rsa-4096": "RSA 4096",
  ed25519: "Ed25519",
} as const;
export type CertificateKey = keyof typeof certificateKeys;
export const certificateKeyNames = Object.keys(certificateKeys) as [CertificateKey, ...CertificateKey[]];
export const certificateUsages = ["server", "client", "code", "email", "time"] as const;
export type CertificateUsage = (typeof certificateUsages)[number];
export const revokeReasons = [
  "unspecified",
  "keyCompromise",
  "affiliationChanged",
  "superseded",
  "cessationOfOperation",
  "privilegeWithdrawn",
] as const;

const keyKind = z.enum(certificateKeyNames);
const usage = z.enum(certificateUsages);
const text = (most: number) => z.string().trim().min(1).max(most);
const days = (most: number) => z.number().int().min(1).max(most);
const subject = z
  .object({
    commonName: text(64),
    organization: text(64),
    unit: text(64),
    locality: text(128),
    state: text(128),
    country: z.string().regex(/^[A-Z]{2}$/, "Two capital letters, such as LY."),
  })
  .partial();
/** `shop.internal` with everything below it, `10.0.0.0/8`, `@example.com`. */
const limits = z.array(text(260)).max(100);
const permitted = limits.describe("Such as shop.internal with everything below it, 10.0.0.0/8 or @example.com.");
const reason = z.enum(revokeReasons).default("unspecified");
const hidden = (it: z.ZodString | typeof pem) => secret(it.meta({ "x-lines": true }));

const AuthorityVersion = z.object({
  version: z.number(),
  state: z.enum(["waiting", "on", "ended", "revoked"]).describe("`waiting` has a request that somebody else signs."),
  request: z.string().nullable(),
  certificate: z.string().nullable(),
  chain: z.string().describe("Every authority above it as PEM, up to the root."),
  serial: z.string().nullable(),
  fingerprint: z.string().nullable(),
  startsAt: when.nullable(),
  endsAt: when.nullable(),
  revokedAt: when.nullable(),
  reason: z.string().nullable(),
  revocations: z.string().nullable().describe("Where the list of revoked certificates is."),
  createdAt: when,
});
export const Authority = z.object({
  id,
  name: z.string(),
  kind: z.enum(["root", "intermediate", "outside", "service"]),
  parent: z.object({ id, name: z.string() }).nullable(),
  state: z.enum(["on", "off", "waiting"]),
  subject,
  keyKind,
  days: z.number(),
  pathLength: z.number().nullable(),
  permitted: z.array(z.string()),
  excluded: z.array(z.string()),
  version: z.number(),
  endsAt: when.nullable(),
  nextRenewalAt: when.nullable(),
  service: z
    .object({
      kind: z.enum(certificateServiceKinds),
      connection: z.object({ id, name: z.string() }),
      settings: z.record(z.string(), z.unknown()),
      dns: z.object({ id, name: z.string() }).nullable().describe("The connection that writes the records into DNS."),
    })
    .nullable()
    .describe("Only for `service`: whom it asks, and how."),
  problem: z.string().nullable(),
  certificates: z.number().describe("How many good ones it has signed."),
  createdAt: when,
});
export const AuthorityWithVersions = Authority.extend({ versions: z.array(AuthorityVersion) });

export const Profile = z.object({
  id,
  name: slug,
  description: z.string(),
  authority: z.object({ id, name: z.string() }),
  permitted: z.array(z.string()),
  excluded: z.array(z.string()),
  wildcards: z.boolean(),
  keyKinds: z.array(keyKind),
  usages: z.array(usage),
  days: z.number(),
  maxDays: z.number(),
  renewDays: z.number().nullable(),
  steps: z.array(ApprovalStep),
  createdAt: when,
});
const profileFields = {
  description: z.string().trim().max(500),
  permitted: permitted.describe("What it may be for. Empty means whatever the authority may sign."),
  excluded: limits,
  wildcards: z.boolean().describe("Whether a name may begin with a star."),
  keyKinds: z.array(keyKind).min(1).max(10).describe("The first one is taken when nobody says otherwise."),
  usages: z.array(usage).min(1).max(5),
  days: days(3650).describe("How long a certificate is good for when nobody says otherwise."),
  maxDays: days(3650),
  renewDays: days(365).nullable().describe("A new one is made so many days before the end."),
  steps: z.array(ApprovalStep).max(10).describe("Who says yes to each new certificate. Empty means nobody has to."),
};

const Record = z.object({ name: z.string(), type: z.enum(["TXT", "CNAME"]), value: z.string() });
const CertificateVersion = z.object({
  version: z.number(),
  state: z.enum(["ordering", "on", "ended", "revoked", "failed"]),
  records: z
    .array(Record)
    .describe("What the authority wants to see in DNS before it signs. Somebody has to write it there."),
  problem: z.string().nullable(),
  certificate: z.string().nullable(),
  chain: z.string().describe("Every authority above it as PEM, up to the root."),
  serial: z.string().nullable(),
  fingerprint: z.string().nullable(),
  startsAt: when.nullable(),
  endsAt: when.nullable(),
  revokedAt: when.nullable(),
  reason: z.string().nullable(),
  createdAt: when,
});
const states = ["good", "ending", "ended", "revoked", "ordering", "failed"] as const;
export const CertificateSummary = z.object({
  id,
  name: z.string(),
  names: z.array(z.string()),
  state: z.enum(states).describe("`ending` has less than a third of its time left, and less than thirty days."),
  profile: z.object({ id, name: z.string() }).nullable(),
  authority: z.object({ id, name: z.string() }).nullable(),
  via: z.string().describe("How it came here: api, acme, est, scep, imported or found."),
  owner: z.object({ kind: z.string(), name: z.string() }),
  keyKind: z.string(),
  hasKey: z.boolean().describe("Whether its private key is kept here."),
  key: z
    .object({ id, name: z.string() })
    .nullable()
    .describe("The encryption key of this project that it is for, when it is one that signs."),
  usages: z.array(usage),
  renewDays: z.number().nullable(),
  version: z.number(),
  startsAt: when.nullable(),
  endsAt: when.nullable(),
  nextTryAt: when.nullable().describe("When a new one is made by itself."),
  problem: z.string().nullable(),
  createdAt: when,
});
/** Where a certificate was seen, on its own way there and not from what somebody wrote down. */
export const CertificatePlace = z.object({
  place: z.string().describe("A host with its port, a Secret with its namespace, or a file."),
  serverName: z.string().nullable().describe("The name that was asked for, where a server has several."),
  search: z.object({ id, name: z.string(), kind: z.string() }),
  version: z.number().describe("Which version is there. An old one there means that the new one did not arrive."),
  firstSeenAt: when,
  lastSeenAt: when,
});
export const CertificateDetails = CertificateSummary.extend({
  subject,
  versions: z.array(CertificateVersion),
  places: z.array(CertificatePlace),
});
/** When somebody has to allow it first, there is a request in place of the certificate. */
const Issued = z.object({
  certificate: CertificateDetails.nullable(),
  request: id.nullable().describe("Somebody has to say yes first. The certificate is made at that moment."),
});

const base = "/v1/projects/{project}";
const serviceSettings = z.record(z.string().max(60), z.unknown());
const authority = `${base}/certificate-authorities/{authority}` as const;
const certificate = `${base}/certificates/{certificate}` as const;
const manage = { access: "certificates.manage", agent: "confirm" } as const;
const see = { access: "certificates.read", agent: "read", quiet: true } as const;

export const authorities = {
  list: get(`${base}/certificate-authorities`, {
    summary: "Certificate authorities of a project",
    ...see,
    response: z.object({ items: z.array(Authority) }),
  }),
  get: get(authority, { summary: "One authority with its certificates", ...see, response: AuthorityWithVersions }),
  start: post(`${base}/certificate-authorities/start`, {
    summary: "Make a root, an authority below it that signs, and a profile, all at once",
    ...manage,
    status: 201,
    body: z.object({
      name: main(text(50)).describe("Such as the name of your company."),
      permitted: main(permitted.default([])),
    }),
    response: z.object({ root: Authority, authority: Authority, profile: Profile }),
  }),
  connect: post(`${base}/certificate-authorities/connect`, {
    summary: "Get certificates from an authority of others, such as Let's Encrypt",
    ...manage,
    status: 201,
    body: z.object({
      name: main(text(64)),
      service: main(z.enum(certificateServiceKinds)),
      connection: main(id),
      settings: main(serviceSettings.default({})),
      dns: main(id.nullable().default(null)).describe(
        "The connection to where the names are kept. Empty means that somebody writes the records by hand.",
      ),
      profile: slug
        .nullable()
        .optional()
        .describe("The rule that is made with it. Its usual name is the one of the service, and `null` makes none."),
    }),
    response: z.object({ authority: Authority, profile: Profile.nullable() }),
  }),
  choices: post(`${base}/connections/{connection}/certificate-choices`, {
    summary: "What an authority of others has to choose from, for one field of its settings",
    access: "certificates.manage",
    agent: "read",
    quiet: true,
    body: z.object({
      kind: z.enum(certificateServiceKinds),
      field: z.string().max(60),
      settings: serviceSettings.default({}),
    }),
    response: z.object({ items: z.array(z.object({ value: z.string(), label: z.string() })) }),
  }),
  create: post(`${base}/certificate-authorities`, {
    summary: "Make a certificate authority",
    ...manage,
    status: 201,
    body: z.object({
      name: main(text(64)),
      kind: main(z.enum(["root", "intermediate", "outside"]))
        .default("intermediate")
        .describe("`outside` gives a request that an authority of another system signs."),
      parent: main(id.optional()).describe("The authority that signs it. Only for `intermediate`."),
      keyKind: keyKind.default("ecdsa-p384"),
      days: days(9125).optional().describe("Ten years for a root and three for the others when it is empty."),
      pathLength: z
        .number()
        .int()
        .min(0)
        .max(10)
        .nullable()
        .optional()
        .describe("How many authorities may stand below it. 0 signs only certificates."),
      permitted: permitted.default([]),
      excluded: limits.default([]),
      subject: subject.omit({ commonName: true }).default({}),
    }),
    response: AuthorityWithVersions,
  }),
  import: post(`${base}/certificate-authorities/import`, {
    summary: "Bring an authority along with its private key",
    ...manage,
    agent: "never",
    status: 201,
    body: z.object({
      name: main(text(64)),
      certificate: main(pem).describe("Its certificate first, then everybody above it."),
      key: hidden(pem),
    }),
    response: AuthorityWithVersions,
  }),
  install: post(`${authority}/certificate`, {
    summary: "Give an authority the certificate that somebody else signed for its request",
    ...manage,
    body: z.object({ certificate: pem.describe("The certificate first, then everybody above it.") }),
    response: AuthorityWithVersions,
  }),
  renew: post(`${authority}/renew`, {
    summary: "Give an authority a new certificate",
    ...manage,
    body: z.object({
      newKey: z
        .boolean()
        .default(true)
        .describe("With the same key everything that it signed goes on standing on the new certificate too."),
      days: days(9125).optional(),
    }),
    response: AuthorityWithVersions,
  }),
  update: patch(authority, {
    summary: "Change an authority, or turn it off and on",
    ...manage,
    body: z
      .object({
        name: text(64),
        state: z.enum(["on", "off"]),
        connection: id,
        settings: serviceSettings,
        dns: id.nullable(),
      })
      .partial(),
    response: AuthorityWithVersions,
  }),
  revoke: post(`${authority}/revoke`, {
    summary: "Take back the certificate of an authority below another one",
    ...manage,
    agent: "never",
    body: z.object({ version: z.number().int().min(1), reason }),
    response: AuthorityWithVersions,
  }),
  delete: del(authority, {
    summary: "Delete an authority that has no good certificates",
    ...manage,
    agent: "never",
    response: done,
  }),
};

export const certificateProfiles = {
  list: get(`${base}/certificate-profiles`, {
    summary: "What certificates may be issued in a project",
    ...see,
    response: z.object({ items: z.array(Profile) }),
  }),
  create: post(`${base}/certificate-profiles`, {
    summary: "Say what may be issued, and by which authority",
    ...manage,
    status: 201,
    body: z.object({
      name: slug,
      authority: main(id),
      description: profileFields.description.default(""),
      permitted: main(profileFields.permitted.default([])),
      excluded: profileFields.excluded.default([]),
      wildcards: profileFields.wildcards.default(false),
      keyKinds: profileFields.keyKinds.default([
        "ecdsa-p256",
        "rsa-3072",
        "ecdsa-p384",
        "ed25519",
        "rsa-2048",
        "rsa-4096",
      ]),
      usages: profileFields.usages.default(["server", "client"]),
      days: profileFields.days.default(90),
      maxDays: profileFields.maxDays.default(398),
      renewDays: profileFields.renewDays.default(30),
      steps: profileFields.steps.default([]),
    }),
    response: Profile,
  }),
  update: patch(`${base}/certificate-profiles/{profile}`, {
    summary: "Change what may be issued from now on",
    ...manage,
    body: z.object({ name: slug, authority: id, ...profileFields }).partial(),
    response: Profile,
  }),
  delete: del(`${base}/certificate-profiles/{profile}`, {
    summary: "Delete a profile. Its certificates stay, and are not renewed",
    ...manage,
    response: done,
  }),
};

export const certificates = {
  list: get(`${base}/certificates`, {
    summary: "Certificates of a project, those that end first at the top",
    ...see,
    query: {
      ...paging,
      search: z.string().max(260).optional(),
      state: z.enum(states).optional(),
      profile: z.string().max(100).optional(),
    },
    response: page(CertificateSummary).extend({
      ending: z.number().describe("How many end soon and are not renewed by themselves."),
    }),
  }),
  get: get(certificate, { summary: "One certificate with every renewal", ...see, response: CertificateDetails }),
  create: post(`${base}/certificates`, {
    summary: "Issue a certificate",
    access: "certificates.issue",
    agent: "write",
    status: 201,
    body: z.object({
      names: main(z.array(text(2000)).max(100).default([])).describe(
        "Host names, addresses, mail addresses or URIs. Empty takes those of the request.",
      ),
      profile: main(z.string().max(100).optional()).describe("Can be left out when the project has only one."),
      commonName: text(64).optional().describe("For a certificate of a person or a program that has no host name."),
      days: days(3650).optional(),
      keyKind: keyKind.optional(),
      usages: z.array(usage).min(1).max(5).optional(),
      renewDays: days(365).nullable().optional().describe("Empty means as the profile says. Null means never."),
      request: pem.optional().describe("A request (CSR), when the private key was made elsewhere and stays there."),
      key: z
        .string()
        .max(100)
        .optional()
        .describe("An encryption key of this project that signs. The certificate is for it, and it stays where it is."),
      reason: z.string().trim().max(500).default("").describe("For those who have to say yes."),
    }),
    response: Issued,
  }),
  import: post(`${base}/certificates/import`, {
    summary: "Keep a certificate from elsewhere here, so nobody forgets when it ends",
    access: "certificates.issue",
    agent: "write",
    status: 201,
    body: z.object({
      certificate: main(pem).describe("The certificate first, then everybody above it."),
      key: main(hidden(pem).optional()),
      replaces: id.optional().describe("The certificate here that it is a renewal of."),
    }),
    response: CertificateDetails,
  }),
  renew: post(`${certificate}/renew`, {
    summary: "Issue the same certificate again",
    access: "certificates.issue",
    agent: "write",
    body: z.object({ request: pem.optional(), days: days(3650).optional() }),
    response: Issued,
  }),
  update: patch(certificate, {
    summary: "Change when a certificate is renewed",
    access: "certificates.issue",
    agent: "write",
    body: z.object({ renewDays: days(365).nullable() }),
    response: CertificateDetails,
  }),
  revoke: post(`${certificate}/revoke`, {
    summary: "Take back a certificate, so nobody accepts it any more",
    access: "certificates.issue",
    agent: "confirm",
    body: z.object({
      version: z.number().int().min(1).optional().describe("Empty means every version that is still good."),
      reason,
    }),
    response: CertificateDetails,
  }),
  files: post(`${certificate}/files`, {
    summary: "Get a certificate with its private key",
    access: "certificates.keys",
    agent: "never",
    sensitive: true,
    body: z.object({
      version: z.number().int().min(1).optional(),
      password: secret(z.string().min(1).max(200))
        .optional()
        .describe("With a password there is also a PKCS #12 file, which Windows and Java read."),
    }),
    response: z.object({
      version: z.number(),
      certificate: z.string(),
      chain: z.string().describe("Every authority between the certificate and the root. A server sends both."),
      root: z.string().nullable().describe("What a client has to trust."),
      key: secret(z.string()).nullable(),
      pfx: secret(z.string()).nullable().describe("As base64."),
    }),
  }),
  delete: del(certificate, {
    summary: "Forget a certificate that has ended or came from elsewhere",
    access: "certificates.manage",
    agent: "confirm",
    response: done,
  }),
};

export const clientKinds = ["acme", "est", "scep", "windows"] as const;
export type CertificateClientKind = (typeof clientKinds)[number];
export const CertificateClient = z.object({
  id,
  name: z.string(),
  kind: z.enum(clientKinds),
  profile: z.object({ id, name: z.string() }),
  open: z
    .boolean()
    .describe("Whether anybody who reaches the address may ask. Only for ACME, and they have to prove their names."),
  prove: z.boolean().describe("Whether the client has to prove that the names are its own. Only for ACME."),
  address: z.string().describe("Where the client finds this server."),
  accounts: z.number().describe("How many have registered with its key. Only for ACME."),
  lastUsedAt: when.nullable(),
  problem: z.object({ text: z.string(), at: when }).nullable().describe("Why it got nothing the last time."),
  createdAt: when,
});
/** Programs that come for certificates in a protocol of their own. */
export const certificateClients = {
  list: get(`${base}/certificate-clients`, {
    summary: "Programs that get certificates over ACME, EST, SCEP or the way of Windows",
    ...see,
    response: z.object({ items: z.array(CertificateClient) }),
  }),
  create: post(`${base}/certificate-clients`, {
    summary: "Let a program get certificates over ACME, EST, SCEP or the way of Windows",
    ...manage,
    agent: "never",
    sensitive: true,
    status: 201,
    body: z.object({
      name: main(text(64)),
      kind: main(z.enum(clientKinds)),
      profile: main(z.string().max(100).optional()).describe("Can be left out when the project has only one."),
      open: z.boolean().default(false),
      prove: z.boolean().default(false),
    }),
    response: CertificateClient.extend({
      user: z.string().describe("For ACME the key id (EAB), for EST and Windows the user name."),
      secret: secret(z.string()).describe(
        "For ACME the key (HMAC), for EST and Windows the password, for SCEP the challenge.",
      ),
    }),
  }),
  delete: del(`${base}/certificate-clients/{client}`, {
    summary: "Cut a program off. Its certificates stay good until they end",
    ...manage,
    response: done,
  }),
};

export const searchKinds = ["network", "kubernetes", "server"] as const;
export type CertificateSearchKind = (typeof searchKinds)[number];
/** Where servers usually keep them. */
export const usualFolders = ["/etc", "/opt", "/srv", "/usr/local", "/var/lib", "/home", "/root"];
const connection = id.describe("The connection that is used to look.");
export const searchSettings = {
  network: z.object({
    targets: z
      .array(z.string().trim().min(1).max(300))
      .min(1)
      .max(200)
      .describe("Names, addresses, ranges such as 10.0.0.0/24 or 10.0.0.5-10.0.0.40. A port may stand behind a colon."),
    ports: z.array(z.number().int().min(1).max(65535)).max(50).default([]).describe("Empty means the usual ones."),
    names: z
      .array(z.string().trim().min(1).max(253))
      .max(200)
      .default([])
      .describe("Asked for at every address too, for servers with several names behind one address."),
    gateway: id.nullable().default(null).describe("Look from inside a network of yours."),
  }),
  kubernetes: z.object({
    connection,
    namespaces: z.array(z.string().max(63)).max(500).default([]).describe("Empty means all."),
    everySecret: z.boolean().default(false).describe("Look into Secrets of every type, and not only those for TLS."),
  }),
  server: z.object({
    connection,
    folders: z
      .array(z.string().regex(/^\/[^\0\n]*$/, "Begins with a slash."))
      .max(50)
      .default([])
      .describe("Empty means the usual ones. Not for Windows, which has a store."),
  }),
} satisfies Record<CertificateSearchKind, z.ZodType>;
const everyHours = z
  .number()
  .int()
  .min(1)
  .max(720)
  .nullable()
  .describe("How often it looks again. Null means only when somebody says so.");
export const CertificateSearch = z.object({
  id,
  name: z.string(),
  kind: z.enum(searchKinds),
  settings: z.record(z.string(), z.unknown()),
  through: z.object({ kind: z.enum(["gateway", "connection"]), id, name: z.string() }).nullable(),
  everyHours: everyHours,
  busy: z.boolean(),
  lastRunAt: when.nullable(),
  nextRunAt: when.nullable(),
  looked: z.number().describe("How many places answered the last time."),
  found: z.number().describe("How many certificates there are now."),
  problem: z.string().nullable(),
  createdAt: when,
});
const search = `${base}/certificate-searches/{search}` as const;
/** Finds certificates that nobody has written down. */
export const certificateSearches = {
  list: get(`${base}/certificate-searches`, {
    summary: "Where this project looks for certificates",
    ...see,
    response: z.object({ items: z.array(CertificateSearch) }),
  }),
  create: post(`${base}/certificate-searches`, {
    summary: "Look for certificates in a network, in a cluster or on a server",
    ...manage,
    status: 201,
    body: z.object({
      name: main(text(64)),
      kind: main(z.enum(searchKinds)),
      settings: main(z.record(z.string(), z.unknown())).describe(
        "For a network its targets, ports, names and gateway. For the others the connection, and which namespaces or folders.",
      ),
      everyHours: everyHours.default(24),
    }),
    response: CertificateSearch,
  }),
  update: patch(search, {
    summary: "Change a search",
    ...manage,
    body: z.object({ name: text(64), settings: z.record(z.string(), z.unknown()), everyHours }).partial(),
    response: CertificateSearch,
  }),
  run: post(`${search}/run`, { summary: "Look again now", ...manage, agent: "write", response: CertificateSearch }),
  delete: del(search, {
    summary: "Stop looking, and forget what only this search has found",
    ...manage,
    response: done,
  }),
};
