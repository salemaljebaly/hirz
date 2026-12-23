import { readFileSync } from "node:fs";
import { environment, type Settings } from "@hirz/config";
import { localRootKey, newKey, parseRootKey, type RootKey, sha256 } from "@hirz/crypto";
import { connect, migrateDatabase } from "@hirz/db";
import { type Fetch, serviceRootKey } from "@hirz/providers";
import { makeAuth, migrateAuth } from "./core/auth";
import type { Services } from "./core/context";
import { Jobs, migrateJobs } from "./core/jobs";
import { Keys } from "./core/keys";
import { makeLog } from "./core/log";
import { mailer, type SendMail } from "./core/mail";
import { outside, reachOutside } from "./core/outside";
import { Telemetry } from "./core/telemetry";
import { Usage } from "./core/usage";

/** The name of a local key says nothing about the key, but tells two of them apart. */
const local = (text: string | undefined): RootKey => {
  const key = parseRootKey(text);
  return localRootKey(key, `local:${sha256(Buffer.concat([Buffer.from("hirz/root-id/"), key])).slice(0, 12)}`);
};
const inService = (name: string, settings: Settings) =>
  serviceRootKey(name, environment(), { endpoint: settings.HIRZ_ROOT_KEY_SERVICE_URL });

export function rootKeyOf(settings: Settings): RootKey {
  if (settings.HIRZ_ROOT_KEY_SERVICE) return inService(settings.HIRZ_ROOT_KEY_SERVICE, settings);
  return local(
    settings.HIRZ_ROOT_KEY_FILE ? readFileSync(settings.HIRZ_ROOT_KEY_FILE, "utf8") : settings.HIRZ_ROOT_KEY,
  );
}
const previousOf = (settings: Settings) => {
  const text = settings.HIRZ_PREVIOUS_ROOT_KEY;
  return text && (/^(aws|gcp|azure|exec):/.test(text) ? inService(text, settings) : local(text));
};
/** Better to stop now with a clear sentence than to start and fail on the first secret. */
async function prove(root: RootKey) {
  const [key, place] = [newKey(), { org: "none", version: 0 }];
  try {
    if ((await root.unwrap(await root.wrap(key, place), place)).equals(key)) return;
  } catch (error) {
    const reason = error instanceof Error ? error.message : "";
    throw new Error(`The root key cannot be used, so the server does not start. ${reason}`, { cause: error });
  }
  throw new Error("The key service gives back another key than it was given.");
}

export async function migrate(settings: Settings) {
  const system = connect(settings.DATABASE_URL, "system", 2);
  try {
    await migrateDatabase(settings.DATABASE_URL, [migrateAuth(settings, system), migrateJobs(settings.DATABASE_URL)]);
  } finally {
    await system.$client.end();
  }
}

export async function start(
  settings: Settings,
  options: { worker?: boolean; mail?: SendMail; log?: (line: string) => void; send?: Fetch } = {},
): Promise<Services & { stop(): Promise<void> }> {
  const telemetry = new Telemetry(
    settings.OTEL_EXPORTER_OTLP_ENDPOINT,
    options.worker ? "hirz-worker" : "hirz-api",
    Object.fromEntries(
      [...settings.OTEL_EXPORTER_OTLP_HEADERS.matchAll(/([^=,\s]+)=([^,]*)/g)].map(([, name, value]) => [name, value]),
    ),
  );
  const log = makeLog(settings.LOG_LEVEL, options.log, telemetry);
  const root = rootKeyOf(settings);
  await prove(root);
  const previous = previousOf(settings) || undefined;
  const app = connect(settings.DATABASE_URL, "app", settings.DATABASE_POOL);
  const system = connect(settings.DATABASE_URL, "system", settings.DATABASE_POOL);
  const mail = options.mail ?? mailer(settings, log);
  const auth = makeAuth(settings, system, mail, log);
  const jobs = new Jobs(settings.DATABASE_URL, log, { worker: !!options.worker });
  await jobs.start();
  const usage = new Usage(system, log);
  const closing: Services["closing"] = [() => usage.stop()];
  return {
    settings,
    app,
    system,
    auth,
    keys: new Keys(root, previous),
    jobs,
    log,
    mail,
    telemetry,
    usage,
    send: options.send ?? outside(settings),
    reach: reachOutside(settings),
    closing,
    async stop() {
      await Promise.all(closing.map((close) => close()));
      await jobs.stop();
      await Promise.all([auth.close(), app.$client.end(), system.$client.end()]);
      await telemetry.stop();
    },
  };
}
