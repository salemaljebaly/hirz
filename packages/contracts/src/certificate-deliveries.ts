import { z } from "zod";
import type { ConnectionKind } from "./connections";
import { del, done, get, id, main, patch, picked, post, secret, when } from "./route";

const text = z.string().trim().min(1).max(500);
const pick = picked(text);
const line = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .regex(/^[^\r\n]*$/, "One line.");

export type DeliveryFacts = {
  title: string;
  connection: ConnectionKind[];
  settings: z.ZodObject;
  /** The keys that it takes. */
  keyKinds: readonly string[];
  /** Two certificates with the same answer would push each other out. */
  place: (settings: any) => (string | undefined)[];
  /** The longest name that it takes, for things that get one of ours. */
  nameLength?: number;
};
const [rsa, curves] = [
  ["rsa-2048", "rsa-3072", "rsa-4096"],
  ["ecdsa-p256", "ecdsa-p384"],
] as const;
const usual = [...curves, ...rsa] as const;
const every = [...usual, "ed25519"] as const;

const region = main(
  z
    .string()
    .regex(/^[a-z]{2}(-[a-z]+)+-\d$/, "Such as eu-central-1.")
    .optional(),
).describe("Empty means the one of the connection.");
const called = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][\w.-]{0,99}$/, "Letters, digits, dots, dashes and underscores.")
  .optional()
  .describe("What it is called there. Empty makes a name from the certificate.");
/** Under which names the parts stand, where a place has names for them. */
const field = (name: string) => z.string().trim().min(1).max(100).default(name);
const fields = {
  certificateField: field("certificate"),
  chainField: field("certificate_chain"),
  keyField: field("private_key"),
};
const files = {
  name: main(called),
  files: main(z.enum(["two", "three", "one", "pfx"]).default("two")).describe(
    "`two` is .crt with the chain in it, and .key. `three` has the chain apart. `one` is a .pem with everything, as HAProxy wants it. `pfx` is PKCS #12, for Java and Windows.",
  ),
  password: secret(z.string().min(1).max(200).optional()).describe("Only for `pfx`."),
};
const commands = {
  before: line
    .optional()
    .describe(
      "A command that runs first. When it fails nothing is written. Such as one that checks the configuration.",
    ),
  after: main(line.optional()).describe(
    "A command that makes the program take the new certificate, such as systemctl reload nginx. When it fails the old files come back.",
  ),
};
const needPassword: [
  (settings: { files?: unknown; password?: unknown }) => boolean,
  { path: string[]; message: string },
] = [
  ({ files, password }) => files !== "pfx" || !!password,
  { path: ["password"], message: "A .pfx file needs a password." },
];
const template = main(picked(text.optional())).describe(
  "Only for Panorama: the template that the certificate goes into.",
);
const push = z
  .boolean()
  .default(true)
  .describe("Only for Panorama: send it on to the firewalls of the template as well.");

/** Every place that a certificate can be brought to, and what it takes. */
export const deliveryKinds = {
  "aws-certificate-manager": {
    title: "AWS Certificate Manager",
    connection: ["aws"],
    settings: z.object({
      region,
      arn: main(picked(text.optional())).describe(
        "A certificate there that gets the new one in its place, so load balancers go on using it. Empty makes one.",
      ),
    }),
    keyKinds: usual,
    place: ({ region, arn }) => (arn ? [arn] : [region]),
  },
  "aws-elastic-load-balancer": {
    title: "AWS load balancer",
    connection: ["aws"],
    settings: z.object({
      region,
      loadBalancer: pick,
      listener: pick.describe("The one that takes HTTPS or TLS."),
      extra: z
        .boolean()
        .default(false)
        .describe("Leave the usual certificate, and show this one only to those who ask for its names (SNI)."),
    }),
    keyKinds: usual,
    place: ({ listener, extra }) => [listener, extra ? "extra" : "usual"],
  },
  "aws-secrets-manager": {
    title: "AWS Secrets Manager",
    connection: ["aws"],
    settings: z.object({
      region,
      secret: main(z.string().trim().min(1).max(512)).describe("Its name. It is made when it is not there."),
      ...fields,
      key: text.optional().describe("The KMS key that encrypts it. Empty means the usual one."),
    }),
    keyKinds: every,
    place: ({ region, secret, certificateField }) => [region, secret, certificateField],
  },
  "azure-key-vault": {
    title: "Azure Key Vault",
    connection: ["azure"],
    settings: z.object({
      vault: main(text).describe("Its name, or its whole address."),
      name: main(
        z
          .string()
          .trim()
          .regex(/^[A-Za-z][A-Za-z0-9-]{0,126}$/, "Letters, digits and dashes.")
          .optional(),
      ).describe("What it is called there. Empty makes a name from the certificate."),
    }),
    keyKinds: usual,
    place: ({ vault, name }) => [vault.toLowerCase(), name?.toLowerCase()],
  },
  chef: {
    title: "Chef",
    connection: ["chef"],
    settings: z.object({
      bag: pick,
      item: main(z.string().trim().min(1).max(200)).describe("It is made when it is not there."),
      encrypted: z.boolean().default(true).describe("With the shared secret of the connection."),
      ...fields,
    }),
    keyKinds: every,
    place: ({ bag, item, certificateField }) => [bag, item, certificateField],
  },
  "cloudflare-custom-certificate": {
    title: "Cloudflare",
    connection: ["cloudflare"],
    settings: z.object({
      zone: pick,
      bundle: z
        .enum(["ubiquitous", "optimal", "force"])
        .default("ubiquitous")
        .describe(
          "Which certificates Cloudflare sends along. `force` takes the chain as it is, for an authority of your own.",
        ),
    }),
    keyKinds: ["ecdsa-p256", "ecdsa-p384", ...rsa],
    place: ({ zone }) => [zone],
  },
  "f5-big-ip": {
    title: "F5 BIG-IP",
    connection: ["f5"],
    settings: z.object({
      partition: z
        .string()
        .trim()
        .regex(/^[\w.-]{1,100}$/)
        .default("Common"),
      profile: main(picked(text.optional())).describe(
        "The SSL profile that shows it. Empty only puts it there under a name that stays.",
      ),
      side: z
        .enum(["client", "server"])
        .default("client")
        .describe("Whether it is a client SSL or a server SSL profile."),
      name: called,
    }),
    keyKinds: usual,
    place: ({ partition, profile, side, name }) => [partition, profile && `${side}/${profile}`, name],
    nameLength: 200,
  },
  "gcp-certificate-manager": {
    title: "Google Certificate Manager",
    connection: ["google-cloud"],
    settings: z.object({
      project: main(text.optional()).describe("Empty means the project of the connection."),
      location: text.default("global"),
      name: main(
        z
          .string()
          .trim()
          .regex(/^[a-z][a-z0-9-]{0,62}$/, "Small letters, digits and dashes.")
          .optional(),
      ).describe("What it is called there. Empty makes a name from the certificate."),
      scope: z.enum(["DEFAULT", "EDGE_CACHE", "ALL_REGIONS", "CLIENT_AUTH"]).default("DEFAULT"),
    }),
    keyKinds: ["ecdsa-p256", "ecdsa-p384", ...rsa],
    place: ({ project, location, name }) => [project, location, name],
  },
  imperva: {
    title: "Imperva",
    connection: ["imperva"],
    settings: z.object({
      site: main(
        z
          .string()
          .trim()
          .regex(/^\d{1,20}$/, "A number."),
      ).describe("The number of the website at Imperva."),
    }),
    keyKinds: ["ecdsa-p256", "ecdsa-p384", ...rsa],
    place: ({ site }) => [site],
  },
  "kemp-loadmaster": {
    title: "Kemp LoadMaster",
    connection: ["kemp"],
    settings: z.object({
      service: main(picked(text.optional())).describe(
        "The virtual service that shows it. Empty only puts it there under a name that stays.",
      ),
      name: called,
    }),
    keyKinds: usual,
    place: ({ service, name }) => [service, name],
    nameLength: 100,
  },
  "linux-server": {
    title: "A Linux server",
    connection: ["ssh"],
    settings: z
      .object({
        folder: main(z.string().regex(/^\/[^\0\r\n]*$/, "Begins with a slash.")).describe("Such as /etc/nginx/tls."),
        ...files,
        ...commands,
        sudo: main(z.boolean().default(false)).describe("Whether the user has to say sudo for this."),
        owner: z
          .string()
          .regex(/^[\w.][\w.-]*\$?$/)
          .optional()
          .describe("Whom the files belong to. Empty means the user of the connection."),
        group: z
          .string()
          .regex(/^[\w.][\w.-]*\$?$/)
          .optional(),
        mode: z
          .string()
          .regex(/^0?[0-7]{3}$/, "Such as 644.")
          .default("644")
          .describe("Who may read the certificate."),
        keyMode: z
          .string()
          .regex(/^0?[0-7]{3}$/, "Such as 600.")
          .default("600")
          .describe("Who may read the key."),
      })
      .refine(...needPassword),
    keyKinds: every,
    place: ({ folder, name }) => [folder.replace(/\/+$/, ""), name],
    nameLength: 100,
  },
  netscaler: {
    title: "NetScaler",
    connection: ["netscaler"],
    settings: z.object({
      server: main(picked(text.optional())).describe(
        "The virtual server that shows it. Empty only puts it there under a name that stays.",
      ),
      sni: z.boolean().default(false).describe("Show it only to those who ask for its names (SNI)."),
      name: called,
    }),
    keyKinds: usual,
    place: ({ server, name }) => [server, name],
    nameLength: 63,
  },
  "nutanix-prism-central": {
    title: "Nutanix Prism Central",
    connection: ["nutanix"],
    settings: z.object({ cluster: pick.describe("Its console shows the certificate. Prism Central is one, too.") }),
    keyKinds: ["ecdsa-p256", "ecdsa-p384", "rsa-2048", "rsa-4096"],
    place: ({ cluster }) => [cluster],
  },
  "palo-alto-networks": {
    title: "Palo Alto Networks",
    connection: ["palo-alto"],
    settings: z.object({ name: main(called), template, push }),
    keyKinds: usual,
    place: ({ template, name }) => [template, name],
    nameLength: 31,
  },
  "palo-alto-networks-ssl-tls-profile": {
    title: "Palo Alto Networks, SSL/TLS profile",
    connection: ["palo-alto"],
    settings: z.object({
      template,
      profile: pick.describe("The SSL/TLS service profile that shows it."),
      vsys: z
        .string()
        .trim()
        .regex(/^vsys\d{1,4}$/, "Such as vsys1.")
        .optional()
        .describe("Only for a profile of one virtual system. Empty means a shared one."),
      name: called,
      push,
    }),
    keyKinds: usual,
    place: ({ template, vsys, profile }) => [template, vsys, `profile/${profile}`],
    nameLength: 31,
  },
  "windows-certificate-store": {
    title: "The certificate store of Windows",
    connection: ["winrm"],
    settings: z.object({
      store: z.enum(["My", "WebHosting"]).default("My"),
      site: main(picked(text.optional())).describe(
        "A website of IIS that shows it. Empty only puts it into the store.",
      ),
      host: text.optional().describe("Only the binding of this name. Empty means every HTTPS binding of the website."),
      readers: z
        .array(z.string().trim().min(1).max(200))
        .max(20)
        .default([])
        .describe("Accounts that may read the key, such as NT AUTHORITY\\NETWORK SERVICE. One in each line."),
      before: commands.before,
      after: line
        .optional()
        .describe("A command that runs once it is in use. When it fails the old one is used again."),
    }),
    keyKinds: usual,
    place: ({ store, site, host }) => [store, site, host],
    nameLength: 100,
  },
  "windows-server": {
    title: "Files on a Windows server",
    connection: ["winrm"],
    settings: z
      .object({
        folder: main(z.string().regex(/^[A-Za-z]:\\[^\0\r\n"<>|?*]*$/, "Such as C:\\certs.")),
        ...files,
        ...commands,
        readers: z
          .array(z.string().trim().min(1).max(200))
          .max(20)
          .default([])
          .describe("Accounts that may read the key besides the administrators. One in each line."),
      })
      .refine(...needPassword),
    keyKinds: every,
    place: ({ folder, name }) => [folder.replace(/\\+$/, "").toLowerCase(), name?.toLowerCase()],
    nameLength: 100,
  },
} as const satisfies Record<string, DeliveryFacts>;
export type DeliveryKind = keyof typeof deliveryKinds;
export type DeliverySettings<K extends DeliveryKind> = z.output<(typeof deliveryKinds)[K]["settings"]>;
export const deliveryKindNames = Object.keys(deliveryKinds) as [DeliveryKind, ...DeliveryKind[]];
export const deliveryFacts = (kind: string): DeliveryFacts => deliveryKinds[kind as DeliveryKind];

export const deliveryStates = ["waiting", "running", "there", "trying", "stuck"] as const;
export type DeliveryState = (typeof deliveryStates)[number];
const settings = z.record(z.string().max(60), z.unknown());
const address = z
  .string()
  .trim()
  .max(300)
  .regex(/^(\[[0-9a-f:]+\]|[^\s/:@]+):\d{1,5}$/i, "A name and a port, such as shop.example.com:443.")
  .nullable()
  .describe("Where to look whether it is really served. The old one goes only after it was seen there.");
export const CertificateDelivery = z.object({
  id,
  certificate: z.object({ id, name: z.string() }),
  kind: z.enum(deliveryKindNames),
  connection: z.object({ id, name: z.string() }),
  settings,
  hasSecret: z.boolean(),
  address,
  state: z
    .enum(deliveryStates)
    .describe("`trying` goes on by itself. `stuck` needs somebody, and is tried again once an hour."),
  problem: z.string().nullable(),
  version: z.number().nullable().describe("Which version of the certificate is there."),
  leftovers: z.number().describe("How many old ones could not be taken away yet."),
  deliveredAt: when.nullable(),
  checkedAt: when.nullable(),
  nextTryAt: when.nullable(),
  createdAt: when,
});
const Found = z.object({
  name: z.string().nullable(),
  endsAt: when.nullable(),
  serial: z.string().nullable(),
  same: z.boolean().describe("Whether it is this certificate already."),
});

const base = "/v1/projects/{project}";
const certificate = `${base}/certificates/{certificate}` as const;
const delivery = `${base}/certificate-deliveries/{delivery}` as const;
const send = { access: "certificates.keys", agent: "confirm" } as const;
const where = {
  kind: main(z.enum(deliveryKindNames)),
  connection: main(id),
  settings: main(secret(settings).default({})),
};
/** Brings certificates to where they are used, and every renewal after them. */
export const certificateDeliveries = {
  list: get(`${base}/certificate-deliveries`, {
    summary: "Where the certificates of a project are sent",
    access: "certificates.read",
    agent: "read",
    quiet: true,
    query: { certificate: z.string().max(100).optional() },
    response: z.object({ items: z.array(CertificateDelivery) }),
  }),
  look: post(`${certificate}/deliveries/look`, {
    summary: "See which certificate a place has now, before another one is sent there",
    access: "certificates.keys",
    agent: "read",
    quiet: true,
    body: z.object(where),
    response: z.object({ now: Found.nullable() }),
  }),
  create: post(`${certificate}/deliveries`, {
    summary: "Send a certificate to a place, and every renewal of it",
    ...send,
    status: 201,
    body: z.object({
      ...where,
      address: main(address.default(null)),
      replace: z
        .boolean()
        .default(false)
        .describe("Whether this one may take the place of another certificate that is there now."),
    }),
    response: CertificateDelivery,
  }),
  update: patch(delivery, {
    summary: "Change where a certificate is sent",
    ...send,
    body: z.object({ connection: id, settings: secret(settings), address, replace: z.boolean() }).partial(),
    response: CertificateDelivery,
  }),
  run: post(`${delivery}/run`, {
    summary: "Send it again now, also when somebody has put another one there",
    access: "certificates.issue",
    agent: "write",
    response: CertificateDelivery,
  }),
  delete: del(delivery, {
    summary: "Send no more. What is there stays there",
    access: "certificates.issue",
    agent: "confirm",
    response: done,
  }),
  choices: post(`${base}/connections/{connection}/delivery-choices`, {
    summary: "What a service has to choose from, for one field of where a certificate goes",
    access: "certificates.keys",
    agent: "read",
    quiet: true,
    body: z.object({ kind: z.enum(deliveryKindNames), field: z.string().max(60), settings: settings.default({}) }),
    response: z.object({ items: z.array(z.object({ value: z.string(), label: z.string() })) }),
  }),
};
