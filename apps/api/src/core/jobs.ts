import { patience, type Queries, type Step } from "@hirz/db";
import { sql } from "drizzle-orm";
import { PgBoss } from "pg-boss";
import type { Log } from "./log";

/** Every background job. A payload holds ids and never a value. */
export type JobData = {
  /** The id of a notice. */
  "mail.send": { id: string };
  "requests.ask-outside": { orgId: string; projectId: string; id: string };
  /** One directory, or all of them when none is named. */
  "directories.sync": { id?: string };
  "secrets.remind": Record<string, never>;
  /** Certificates and profiles of mobile apps that end. */
  "mobile.endings": Record<string, never>;
  "cleanup.run": Record<string, never>;
  "audit.deliver": Record<string, never>;
  /** With `check` the other side is looked at even when nothing changed here. */
  "syncs.run": { id: string; check?: boolean };
  "syncs.due": Record<string, never>;
  /** One connection, or without a name all that were not looked at for a day. */
  "connections.check": { id?: string };
  /** One lease whose time may have come, and all those that have to end for another reason. */
  "leases.end": { id: string };
  "leases.sweep": Record<string, never>;
  "rotations.run": { id: string };
  "rotations.due": Record<string, never>;
  "gateways.watch": Record<string, never>;
  "decoys.check": Record<string, never>;
  "keys.due": Record<string, never>;
  "certificates.due": Record<string, never>;
  /** One order at an authority of others. */
  "certificates.order": { id: string; version: number };
  /** One search. */
  "certificates.search": { id: string };
  "certificates.searches": Record<string, never>;
  /** One place that a certificate is sent to. */
  "certificates.deliver": { id: string; check?: boolean };
  "certificates.deliveries": Record<string, never>;
  /** One repository, and commits that somebody says were pushed. */
  "repositories.read": { id: string; pushed?: string[] };
  "repositories.due": Record<string, never>;
  /** Sessions whose time is over, credentials that are being changed, and accounts that nobody has tried for a day. */
  "sessions.due": Record<string, never>;
  "accounts.check": Record<string, never>;
  "accounts.search": { id: string };
  "accounts.searches": Record<string, never>;
  /** One project, or all where something waits. */
  "webhooks.deliver": { projectId?: string };
  "billing.due": Record<string, never>;
  /** One invoice. */
  "billing.collect": { id: string };
};
export type JobName = keyof JobData;

export const queues: Record<JobName, { schedule?: string; retries?: number; seconds?: number; atOnce?: number }> = {
  "mail.send": { retries: 8 },
  "requests.ask-outside": { retries: 0, seconds: 60 },
  "directories.sync": { schedule: "23 * * * *", retries: 1 },
  "secrets.remind": { schedule: "*/15 * * * *" },
  // They are opened to be read, and none ends from one hour to the next.
  "mobile.endings": { schedule: "17 */6 * * *", seconds: 900 },
  "cleanup.run": { schedule: "7 * * * *", seconds: 900 },
  "audit.deliver": { schedule: "* * * * *", retries: 0, seconds: 600 },
  // The sync itself remembers when to try again.
  "syncs.run": { retries: 0, seconds: 660, atOnce: 8 },
  "syncs.due": { schedule: "* * * * *", retries: 0 },
  "connections.check": { schedule: "41 * * * *", retries: 0, seconds: 900 },
  // They remember themselves when to try again.
  "leases.end": { retries: 0, seconds: 300, atOnce: 8 },
  "leases.sweep": { schedule: "* * * * *", retries: 0 },
  "rotations.run": { retries: 0, seconds: 600, atOnce: 8 },
  "rotations.due": { schedule: "* * * * *", retries: 0 },
  "gateways.watch": { schedule: "* * * * *", retries: 0 },
  "decoys.check": { schedule: "* * * * *", retries: 0, seconds: 600 },
  "keys.due": { schedule: "* * * * *", retries: 0 },
  "certificates.due": { schedule: "* * * * *", retries: 0, seconds: 600 },
  // It remembers itself when to go on.
  "certificates.order": { retries: 0, seconds: 600, atOnce: 8 },
  // The search itself knows when it is due.
  "certificates.search": { retries: 0, seconds: 2400, atOnce: 2 },
  "certificates.searches": { schedule: "* * * * *", retries: 0 },
  // A firewall takes many minutes to commit. The delivery itself knows when to try again.
  "certificates.deliver": { retries: 0, seconds: 1500, atOnce: 8 },
  "certificates.deliveries": { schedule: "* * * * *", retries: 0 },
  // The repository itself knows when it is due.
  "repositories.read": { retries: 0, seconds: 2400, atOnce: 2 },
  "repositories.due": { schedule: "* * * * *", retries: 0 },
  "sessions.due": { schedule: "* * * * *", retries: 0 },
  "accounts.check": { schedule: "*/10 * * * *", retries: 0, seconds: 1200 },
  // The search itself knows when it is due.
  "accounts.search": { retries: 0, seconds: 1200 },
  "accounts.searches": { schedule: "* * * * *", retries: 0 },
  "webhooks.deliver": { schedule: "* * * * *", retries: 0, seconds: 600, atOnce: 4 },
  "billing.due": { schedule: "* * * * *", retries: 0 },
  // An invoice remembers itself when to try again.
  "billing.collect": { retries: 0, seconds: 170, atOnce: 4 },
};
export const deadLetter = "dead-letters";
export const jobsSchema = "jobs";

export class Jobs {
  readonly boss: PgBoss;
  constructor(url: string, log: Log, options: { worker: boolean; watchSeconds?: number }) {
    const watch = options.watchSeconds ?? 15;
    this.boss = new PgBoss({
      ...patience,
      connectionString: url,
      schema: jobsSchema,
      max: options.worker ? 6 : 2,
      migrate: false,
      createSchema: false,
      supervise: options.worker,
      schedule: options.worker,
      superviseIntervalSeconds: watch,
      monitorIntervalSeconds: watch,
      application_name: "hirz-jobs",
    });
    this.boss.on("error", (error) => log.error("The job queue reported an error", { error }));
  }

  /** The job is stored in the caller's transaction: no commit, no job. */
  async send<N extends JobName>(
    tx: Queries,
    name: N,
    data: JobData[N],
    options: { startAfter?: Date | number; singletonKey?: string } = {},
  ) {
    return this.boss.send(name, data, {
      ...options,
      db: {
        executeSql: async (text, values) => {
          const { rows } = await tx.execute(bind(text, values ?? []));
          return { rows };
        },
      },
    });
  }
  start = () => this.boss.start();
  stop = () => this.boss.stop({ graceful: true, timeout: 20_000 });
}

/** pg-boss speaks `$1`; Drizzle wants its own pieces. */
function bind(text: string, values: unknown[]) {
  const parts = text.split(/\$(\d+)/);
  return sql.join(parts.map((part, i) => (i % 2 ? sql.param(values[Number(part) - 1]) : sql.raw(part))));
}

export const migrateJobs =
  (url: string): Step =>
  async () => {
    const boss = new PgBoss({
      connectionString: url,
      schema: jobsSchema,
      supervise: false,
      schedule: false,
      max: 2,
    });
    boss.on("error", () => {});
    await boss.start();
    try {
      await boss.createQueue(deadLetter, { retryLimit: 0, retentionSeconds: 90 * 24 * 3600 });
      for (const [name, queue] of Object.entries(queues)) {
        const settings = {
          retryLimit: queue.retries ?? 3,
          retryDelay: 5,
          retryBackoff: true,
          expireInSeconds: queue.seconds ?? 300,
          heartbeatSeconds: 10,
          deadLetter,
        };
        await boss.createQueue(name, settings);
        await boss.updateQueue(name, settings);
        if (queue.schedule) await boss.schedule(name, queue.schedule);
      }
    } finally {
      await boss.stop({ graceful: false });
    }
    return `
    grant usage on schema ${jobsSchema} to hirz_app, hirz_system;
    grant select, insert on all tables in schema ${jobsSchema} to hirz_app;
    grant all on all tables in schema ${jobsSchema} to hirz_system;
    grant execute on all functions in schema ${jobsSchema} to hirz_app, hirz_system;
  `;
  };
