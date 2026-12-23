import { z } from "zod";
import type { ConnectionKind } from "./connections";
import { main, picked } from "./route";

const text = z.string().trim().min(1).max(500);
const pick = picked(text);

export type CertificateServiceFacts = {
  title: string;
  connection: ConnectionKind[];
  settings: z.ZodObject;
  /** The keys that it signs. The first one is the usual one. */
  keyKinds: readonly string[];
  usages: readonly string[];
  names: readonly ("dns" | "ip" | "email" | "url")[];
  wildcards: boolean;
  /** The longest time that it signs for. */
  maxDays: number;
  /** It decides itself how long a certificate is good for. */
  ownDays?: boolean;
  /** It wants to see in DNS that a name is ours: always, or only for names that it does not know yet. */
  dns?: "always" | "sometimes";
  /** It makes the private key and sends it along, so nobody can bring a request. */
  ownKey?: boolean;
};
const [server, both] = [["server"], ["server", "client"]] as const;
const [rsa, curves] = [
  ["rsa-2048", "rsa-3072", "rsa-4096"],
  ["ecdsa-p256", "ecdsa-p384"],
] as const;
const all = [...curves, ...rsa] as const;
/** Public authorities may sign for so long at most since March 2026, and for less every year. */
const publicDays = 199;
const acme = {
  keyKinds: all,
  usages: server,
  names: ["dns"],
  wildcards: true,
  maxDays: publicDays,
  ownDays: true,
  dns: "always",
} as const;
const profile = picked(text.optional()).describe(
  "Some authorities sign in several ways, such as shortlived at Let's Encrypt. Empty means the usual one.",
);

/** Every authority of others that certificates can come from, and what it can and cannot do. */
export const certificateServices = {
  "lets-encrypt": {
    ...acme,
    title: "Let's Encrypt",
    connection: ["lets-encrypt"],
    settings: z.object({ profile }),
  },
  zerossl: { ...acme, title: "ZeroSSL", connection: ["zerossl"], settings: z.object({ profile }) },
  acme: {
    ...acme,
    title: "ACME",
    connection: ["acme"],
    settings: z.object({ profile }),
    usages: both,
    maxDays: 825,
  },
  digicert: {
    title: "DigiCert",
    connection: ["digicert"],
    settings: z.object({
      product: pick.describe("Such as ssl_basic for one that everybody trusts, or private_ssl_flex."),
      organization: pick,
      authority: text.optional().describe("The id of the authority that signs, for private certificates."),
    }),
    keyKinds: all,
    usages: both,
    names: ["dns"],
    wildcards: true,
    maxDays: 397,
    dns: "sometimes",
  },
  sectigo: {
    title: "Sectigo",
    connection: ["sectigo"],
    settings: z.object({ organization: pick, profile: pick.describe("What Sectigo calls a certificate profile.") }),
    keyKinds: all,
    usages: both,
    names: ["dns", "ip"],
    wildcards: true,
    maxDays: 397,
  },
  godaddy: { ...acme, title: "GoDaddy", connection: ["godaddy"], settings: z.object({}), keyKinds: rsa },
  venafi: {
    title: "CyberArk Certificate Manager",
    connection: ["venafi"],
    settings: z.object({
      application: pick,
      template: pick.describe("The issuing template. It decides which authority signs."),
    }),
    keyKinds: all,
    usages: both,
    names: ["dns", "ip", "email", "url"],
    wildcards: true,
    maxDays: 825,
  },
  "aws-acm": {
    title: "AWS Certificate Manager",
    connection: ["aws"],
    settings: z.object({
      region: main(text.optional()).describe("Empty means the one of the connection."),
    }),
    keyKinds: ["ecdsa-p256", "ecdsa-p384", "rsa-2048"],
    usages: server,
    names: ["dns"],
    wildcards: true,
    maxDays: publicDays,
    ownDays: true,
    dns: "always",
    ownKey: true,
  },
  "aws-pca": {
    title: "AWS Private CA",
    connection: ["aws"],
    settings: z.object({
      region: main(text.optional()).describe("Empty means the one of the connection."),
      authority: pick.describe("The ARN of the authority."),
    }),
    keyKinds: all,
    usages: ["server", "client", "code"],
    names: ["dns", "ip", "email", "url"],
    wildcards: true,
    maxDays: 3650,
  },
  "gcp-cas": {
    title: "Google Certificate Authority Service",
    connection: ["google-cloud"],
    settings: z.object({
      project: main(text.optional()).describe("Empty means the project of the connection."),
      location: pick.describe("Such as europe-west1."),
      pool: pick,
      authority: text.optional().describe("One authority of the pool. Empty means that Google chooses."),
    }),
    keyKinds: all,
    usages: ["server", "client", "code", "email", "time"],
    names: ["dns", "ip", "email", "url"],
    wildcards: true,
    maxDays: 3650,
  },
  adcs: {
    title: "Active Directory Certificate Services",
    connection: ["winrm"],
    settings: z.object({
      authority: pick.describe("The computer and the name of the authority, such as ca.example.com\\Shop CA."),
      template: pick,
    }),
    keyKinds: all,
    usages: ["server", "client", "code", "email", "time"],
    names: ["dns", "ip", "email", "url"],
    wildcards: true,
    maxDays: 3650,
    ownDays: true,
  },
} as const satisfies Record<string, CertificateServiceFacts>;
export type CertificateServiceKind = keyof typeof certificateServices;
export type CertificateServiceSettings<K extends CertificateServiceKind> = z.output<
  (typeof certificateServices)[K]["settings"]
>;
export const certificateServiceKinds = Object.keys(certificateServices) as [
  CertificateServiceKind,
  ...CertificateServiceKind[],
];
export const certificateServiceFacts = (kind: string): CertificateServiceFacts =>
  certificateServices[kind as CertificateServiceKind];
/** Those that can put the records into DNS which such an authority wants to see. */
export const dnsConnections = ["cloudflare", "aws", "google-cloud", "azure", "digital-ocean"] as const;
