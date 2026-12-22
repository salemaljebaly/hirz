import { readFileSync } from "node:fs";
import type { Settings } from "@hirz/config";
import { localRootKey, parseRootKey, type RootKey, sha256 } from "@hirz/crypto";
import { connect, migrateDatabase } from "@hirz/db";
import { makeAuth, migrateAuth } from "./core/auth";
import type { Services } from "./core/context";
import { Jobs, migrateJobs } from "./core/jobs";
import { Keys } from "./core/keys";
import { makeLog } from "./core/log";
import { mailer, type SendMail } from "./core/mail";

/** The name of a local key says nothing about the key, but tells two of them apart. */
const local = (text: string | undefined): RootKey => {
  const key = parseRootKey(text);
  return localRootKey(key, `local:${sha256(Buffer.concat([Buffer.from("hirz/root-id/"), key])).slice(0, 12)}`);
};

export function rootKeyOf(settings: Settings): RootKey {
  return local(
    settings.HIRZ_ROOT_KEY_FILE ? readFileSync(settings.HIRZ_ROOT_KEY_FILE, "utf8") : settings.HIRZ_ROOT_KEY,
  );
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
  options: { worker?: boolean; mail?: SendMail; log?: (line: string) => void } = {},
): Promise<Services & { stop(): Promise<void> }> {
  const log = makeLog(settings.LOG_LEVEL, options.log);
  const root = rootKeyOf(settings);
  const previous = settings.HIRZ_PREVIOUS_ROOT_KEY ? local(settings.HIRZ_PREVIOUS_ROOT_KEY) : undefined;
  const app = connect(settings.DATABASE_URL, "app", settings.DATABASE_POOL);
  const system = connect(settings.DATABASE_URL, "system", settings.DATABASE_POOL);
  const mail = options.mail ?? mailer(settings, log);
  const auth = makeAuth(settings, system, mail);
  const jobs = new Jobs(settings.DATABASE_URL, log, { worker: !!options.worker });
  await jobs.start();
  return {
    settings,
    app,
    system,
    auth,
    keys: new Keys(root, previous),
    jobs,
    log,
    mail,
    async stop() {
      await jobs.stop();
      await Promise.all([auth.close(), app.$client.end(), system.$client.end()]);
    },
  };
}
