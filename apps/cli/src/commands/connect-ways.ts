import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { bundleOf } from "@hirz/broker";
import { type Account, type AccountKind, accountKinds } from "@hirz/contracts";
import type { SessionHello } from "@hirz/tunnel";
import type { z } from "zod";

export type Opened = {
  account: z.infer<typeof Account>;
  host: string;
  port: number;
  hello: SessionHello;
  folder: string;
  /** The one that the person uses. */
  shell: string | undefined;
};
export type Way = {
  /** What a program finds in its environment. Nothing in it opens anything but this session. */
  env: Record<string, string>;
  /** What is started when nobody names a program, if it is on this machine. */
  usual: string[][];
  /** Stands for `{url}` among the arguments. */
  url: string;
  /** Has to run before the program does. */
  first?: string[];
};
/** Some programs send nothing without a name and a password. These open nothing. */
const nobody = "hirz";

const text = ({ account }: Opened, name: string) => {
  const value = account.settings[name];
  return typeof value === "string" ? value : "";
};
const fileIn = ({ folder }: Opened, name: string, content: string) => {
  const path = join(folder, name);
  writeFileSync(path, content, { mode: 0o600 });
  return path;
};
const shell = (it: Opened) => [[it.shell ?? (process.platform === "win32" ? "powershell" : "sh")]];

const postgres = (it: Opened): Way => {
  const { host, port } = it;
  const database = text(it, "database");
  const url = `postgresql://${nobody}@${host}:${port}/${encodeURIComponent(database)}?sslmode=disable`;
  const own = { PGHOST: host, PGPORT: String(port), PGUSER: nobody, PGDATABASE: database, PGSSLMODE: "disable" };
  return { url, env: { DATABASE_URL: url, ...own }, usual: [["psql"]] };
};
/** The programs of clouds go through a proxy that only this session has, and believe its certificate. */
const cloud = (it: Opened) => {
  const { host, port, hello } = it;
  const url = `http://${nobody}:${hello.token}@${host}:${port}`;
  const bundle = fileIn(it, "bundle.pem", bundleOf(hello.certificate!));
  const names = [
    "CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE",
    "SSL_CERT_FILE",
    "REQUESTS_CA_BUNDLE",
    "CURL_CA_BUNDLE",
    "AWS_CA_BUNDLE",
  ];
  return {
    url,
    usual: shell(it),
    env: {
      ...{ HTTPS_PROXY: url, https_proxy: url, HTTP_PROXY: url, http_proxy: url, NODE_USE_ENV_PROXY: "1" },
      NODE_EXTRA_CA_CERTS: fileIn(it, "ca.pem", hello.certificate!),
      ...Object.fromEntries(names.map((name) => [name, bundle])),
    },
  };
};

const ways: { [K in AccountKind]?: (it: Opened) => Way } = {
  ssh(it) {
    const { account, host, port } = it;
    const server = `  HostName ${host}\n  Port ${port}\n  User ${nobody}\n`;
    // The server behind it was checked by whoever is in between.
    const quiet = "  StrictHostKeyChecking no\n  UserKnownHostsFile /dev/null\n  LogLevel ERROR\n";
    const config = fileIn(it, "ssh", `Host ${account.name}\n${server}${quiet}`);
    const run = `ssh -F ${config}`;
    return {
      url: `ssh://${nobody}@${host}:${port}`,
      env: { HIRZ_SSH_CONFIG: config, GIT_SSH_COMMAND: run, RSYNC_RSH: run },
      usual: [],
    };
  },
  postgresql: postgres,
  cockroachdb: postgres,
  mysql(it) {
    const { host, port } = it;
    const database = text(it, "database");
    const url = `mysql://${nobody}@${host}:${port}/${encodeURIComponent(database)}`;
    const to = [`--host=${host}`, `--port=${port}`, `--user=${nobody}`, ...(database ? [database] : [])];
    return {
      url,
      env: { DATABASE_URL: url, MYSQL_HOST: host, MYSQL_TCP_PORT: String(port) },
      usual: [
        ["mysql", ...to],
        ["mariadb", ...to],
      ],
    };
  },
  mssql(it) {
    const { host, port } = it;
    const database = text(it, "database");
    const url = `sqlserver://${host}:${port};database=${database};user=${nobody};password=${nobody};encrypt=false`;
    const own = { SQLCMDSERVER: `${host},${port}`, SQLCMDUSER: nobody, SQLCMDPASSWORD: nobody, SQLCMDDBNAME: database };
    return { url, env: { DATABASE_URL: url, ...own }, usual: [["sqlcmd", "-No"]] };
  },
  mongodb(it) {
    const url = `mongodb://${it.host}:${it.port}/${encodeURIComponent(text(it, "database"))}?directConnection=true`;
    return { url, env: { DATABASE_URL: url, MONGODB_URI: url }, usual: [["mongosh", url]] };
  },
  redis({ host, port }) {
    const url = `redis://${host}:${port}`;
    const to = ["-h", host, "-p", String(port)];
    return {
      url,
      env: { REDIS_URL: url },
      usual: [
        ["redis-cli", ...to],
        ["valkey-cli", ...to],
      ],
    };
  },
  clickhouse({ host, port }) {
    const url = `http://${host}:${port}`;
    return { url, env: { CLICKHOUSE_URL: url }, usual: [] };
  },
  kubernetes(it) {
    const url = `http://${it.host}:${it.port}`;
    const { name } = it.account;
    const context = { cluster: name, user: nobody, namespace: text(it, "namespace") || "default" };
    const config = {
      ...{ apiVersion: "v1", kind: "Config", "current-context": name },
      clusters: [{ name, cluster: { server: url } }],
      users: [{ name: nobody, user: {} }],
      contexts: [{ name, context }],
    };
    return { url, env: { KUBECONFIG: fileIn(it, "kubeconfig", JSON.stringify(config, null, 2)) }, usual: shell(it) };
  },
  "aws-iam"(it) {
    const { env, ...rest } = cloud(it);
    const region = text(it, "region");
    const keys = { AWS_ACCESS_KEY_ID: nobody, AWS_SECRET_ACCESS_KEY: nobody, AWS_SESSION_TOKEN: "" };
    const own = { ...keys, AWS_REGION: region, AWS_DEFAULT_REGION: region, AWS_EC2_METADATA_DISABLED: "true" };
    return { ...rest, env: { ...env, ...own } };
  },
  "azure-cli"(it) {
    const { env, ...rest } = cloud(it);
    // It keeps who is signed in, and that must not stay after the session.
    const own = { AZURE_CONFIG_DIR: it.folder, AZURE_CORE_COLLECT_TELEMETRY: "false" };
    const who = ["--username", "00000000-0000-0000-0000-000000000000", "--password", nobody];
    const at = ["--tenant", text(it, "tenant"), "--allow-no-subscriptions", "--output", "none"];
    return { ...rest, env: { ...env, ...own }, first: ["az", "login", "--service-principal", ...who, ...at] };
  },
  "gcp-service-account"(it) {
    const { env, ...rest } = cloud(it);
    const project = text(it, "project");
    const own = {
      ...{ CLOUDSDK_AUTH_ACCESS_TOKEN: nobody, GOOGLE_OAUTH_ACCESS_TOKEN: nobody },
      ...{ CLOUDSDK_CORE_PROJECT: project, GOOGLE_CLOUD_PROJECT: project },
      CLOUDSDK_CORE_DISABLE_USAGE_REPORTING: "true",
      CLOUDSDK_CORE_CHECK_GCE_METADATA: "false",
    };
    return { ...rest, env: { ...env, ...own } };
  },
};
/** How the programs of each kind find their way through a session. */
export const wayTo = (it: Opened): Way => ways[it.account.kind]!(it);
export const hasWay = (kind: AccountKind) =>
  kind in ways && (accountKinds[kind].ways as readonly string[]).includes("program");
