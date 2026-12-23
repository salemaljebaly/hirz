import { readFileSync } from "node:fs";
import { z } from "zod";

/** Of the whole product: every program, image and package carries the same one. */
export { version } from "../../../package.json";

/**
 * Every setting of the servers, read once at start. A missing or wrong one
 * stops the start with a sentence that says what to do.
 */
const yes = z.enum(["true", "false"]).transform((v) => v === "true");

const list = z
  .string()
  .default("")
  .transform((text) =>
    text
      .toLowerCase()
      .split(/[\s,]+/)
      .filter(Boolean),
  );

const Settings = z.object({
  /** The address people open. Links, cookies and redirects are built from it. */
  HIRZ_URL: z
    .url()
    .default("http://localhost:3000")
    .transform((v) => v.replace(/\/$/, "")),
  HIRZ_PORT: z.coerce.number().int().default(4000),
  /** Where the worker says that it lives, at `/health` and `/ready`. */
  HIRZ_WORKER_PORT: z.coerce.number().int().default(4001),
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, "has to start with postgres://"),
  DATABASE_POOL: z.coerce.number().int().min(2).default(10),
  /** 32 random bytes, or where to find the key service that holds the root key. */
  HIRZ_ROOT_KEY: z.string().optional(),
  HIRZ_ROOT_KEY_FILE: z.string().optional(),
  HIRZ_ROOT_KEY_SERVICE: z.string().optional(),
  /** Another address for the key service, such as a private one. */
  HIRZ_ROOT_KEY_SERVICE_URL: z.url().optional(),
  /** The root key that was used before, while the stored keys move to the new one. A key, or the name of a service. */
  HIRZ_PREVIOUS_ROOT_KEY: z.string().optional(),
  HIRZ_SESSION_SECRET: z.string().min(32, "has to be 32 characters or more"),
  /** How many proxies of yours stand in front. Forwarding headers beyond them are ignored. */
  HIRZ_TRUSTED_PROXIES: z.coerce.number().int().min(0).max(5).default(0),
  HIRZ_SIGN_UP: z.enum(["open", "invited"]).default("open"),
  /** The first account runs the server. With this, it is made only by who has the code: the installation shows it in a link. */
  HIRZ_SETUP_CODE: z.string().min(16, "has to be 16 characters or more").optional(),
  HIRZ_ALLOW_PRIVATE_TARGETS: yes.default(false),
  /** Domains that need no DNS record to be verified, for names that only exist in your own network. */
  HIRZ_OWN_DOMAINS: list,
  /** Name servers to ask for the records that prove a domain. Empty means those of the system. */
  HIRZ_NAME_SERVERS: list,
  /** A relay for gateways that runs on its own, and the secret it shares with this server. Without them the server is the relay. */
  HIRZ_RELAY_URL: z.url().optional(),
  HIRZ_RELAY_SECRET: z.string().min(32, "has to be 32 characters or more").optional(),
  /** The port for databases and storage systems that ask for keys in the protocol KMIP. Without it nobody answers them. */
  HIRZ_KMIP_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  /** The names and addresses at which they find this server. Empty means the host of HIRZ_URL. */
  HIRZ_KMIP_NAMES: list,
  /**
   * Where everybody finds the lists of revoked certificates. It stands in each
   * certificate and has to be plain HTTP: programs do not check a certificate to
   * check a certificate. Empty means HIRZ_URL with http.
   */
  HIRZ_PKI_URL: z
    .url()
    .transform((v) => v.replace(/\/$/, ""))
    .optional(),
  /** What the proxy for agents that comes with this server proves itself with. It serves every organisation. */
  HIRZ_PROXY_SECRET: z.string().min(32, "has to be 32 characters or more").optional(),
  /** A key of Stripe. With it this server sells the plans, as the hosted service does. Without it there are no plans and no limits. */
  STRIPE_SECRET_KEY: z
    .string()
    .regex(/^(sk|rk)_/, "is a secret or restricted key, and starts with sk_ or rk_")
    .optional(),
  /** Where people write to whoever runs the server. */
  HIRZ_CONTACT: z.email().optional(),
  /** Nobody gets in before they opened the link in the mail that was sent to them. Needs SMTP_URL. */
  HIRZ_CONFIRM_EMAIL: yes.default(false),
  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().default("Hirz <no-reply@localhost>"),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  GITLAB_CLIENT_ID: z.string().optional(),
  GITLAB_CLIENT_SECRET: z.string().optional(),
  /** An OpenTelemetry collector that takes traces and error lines as JSON over HTTP. */
  OTEL_EXPORTER_OTLP_ENDPOINT: z.url().optional(),
  /** `name=value` pairs, separated with commas. */
  OTEL_EXPORTER_OTLP_HEADERS: z.string().default(""),
  /** Opens /metrics to whoever sends this as a bearer token. */
  HIRZ_METRICS_TOKEN: z.string().min(16, "has to be 16 characters or more").optional(),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

export type Settings = z.output<typeof Settings>;

export class WrongSettings extends Error {
  override name = "WrongSettings";
}

/** Any setting can come from a file, the way container platforms hand over secrets. */
export const setting = (name: string, source: Record<string, string | undefined> = process.env) => {
  const file = name === "HIRZ_ROOT_KEY_FILE" ? undefined : source[`${name}_FILE`];
  return file ? readFileSync(file, "utf8").trim() : source[name];
};
export function readSettings(source: Record<string, string | undefined> = process.env): Settings {
  const values: Record<string, string> = {};
  for (const name of Object.keys(Settings.shape)) {
    const value = setting(name, source);
    if (value) values[name] = value;
  }
  const result = Settings.safeParse(values);
  if (!!values.HIRZ_RELAY_URL !== !!values.HIRZ_RELAY_SECRET)
    throw new WrongSettings("HIRZ_RELAY_URL and HIRZ_RELAY_SECRET belong together. One of them is missing.");
  if (values.HIRZ_CONFIRM_EMAIL === "true" && !values.SMTP_URL)
    throw new WrongSettings("HIRZ_CONFIRM_EMAIL needs SMTP_URL, or nobody can sign up.");
  if (result.success) return result.data;
  // The value itself is never repeated: it may be a password with a typing mistake.
  const lines = result.error.issues.map((issue) => `  ${issue.path.join(".")}: ${issue.message}`);
  throw new WrongSettings(`The settings are not complete:\n${lines.join("\n")}`);
}

export const testDatabaseUrl = () =>
  process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:54329/postgres";
/** What the command-line client reads. It has no server settings. */
export const environment = () => process.env;
