import type { Services } from "./core/context";
import { type JobData, type JobName, queues } from "./core/jobs";
import { dueSessions } from "./modules/accounts/ends";
import { checkLogins } from "./modules/accounts/health";
import { dueAccountSearches, runAccountSearch } from "./modules/accounts/searches";
import { askOutsideFor } from "./modules/approvals";
import { deliverAudit } from "./modules/audit/streams";
import { billingDue, collect } from "./modules/billing/engine";
import { dueDeliveries, runDelivery } from "./modules/certificates/deliveries/engine";
import { dueCertificates } from "./modules/certificates/due";
import { runOrder } from "./modules/certificates/orders";
import { dueSearches, runSearch } from "./modules/certificates/search/run";
import { cleanUp } from "./modules/cleanup";
import { checkConnections } from "./modules/connections";
import { checkDecoys } from "./modules/decoys/engine";
import { syncDirectories } from "./modules/directories/github";
import { endLease, sweepLeases } from "./modules/dynamic/engine";
import { deliverWebhooks } from "./modules/events/deliver";
import { watchGateways } from "./modules/gateways";
import { dueKeys } from "./modules/keys/engine";
import { tellMobileEndings } from "./modules/mobile/endings";
import { sendMail } from "./modules/notices";
import { remind } from "./modules/reminders";
import { dueRotations, runRotation } from "./modules/rotations/engine";
import { dueRepositories, readRepository } from "./modules/scanning/read";
import { dueSyncs, runSync } from "./modules/syncs/engine";

type Handler<N extends JobName> = (services: Services, data: JobData[N]) => Promise<void>;
const handlers: { [N in JobName]?: Handler<N> } = {
  "secrets.remind": remind,
  "mobile.endings": tellMobileEndings,
  "cleanup.run": cleanUp,
  "mail.send": sendMail,
  "requests.ask-outside": askOutsideFor,
  "directories.sync": syncDirectories,
  "audit.deliver": deliverAudit,
  "syncs.run": runSync,
  "syncs.due": dueSyncs,
  "connections.check": checkConnections,
  "leases.end": endLease,
  "leases.sweep": sweepLeases,
  "rotations.run": runRotation,
  "rotations.due": dueRotations,
  "decoys.check": checkDecoys,
  "keys.due": dueKeys,
  "certificates.due": dueCertificates,
  "certificates.order": runOrder,
  "repositories.read": readRepository,
  "repositories.due": dueRepositories,
  "certificates.search": runSearch,
  "certificates.searches": dueSearches,
  "certificates.deliver": runDelivery,
  "certificates.deliveries": dueDeliveries,
  "gateways.watch": watchGateways,
  "sessions.due": dueSessions,
  "accounts.check": checkLogins,
  "accounts.search": runAccountSearch,
  "accounts.searches": dueAccountSearches,
  "webhooks.deliver": deliverWebhooks,
  "billing.due": billingDue,
  "billing.collect": collect,
};

/** Starts taking jobs. A handler that throws is tried again, later and later, then lands in the dead letters. */
export async function work(services: Services) {
  for (const [name, handler] of Object.entries(handlers) as [JobName, Handler<JobName>][]) {
    await services.jobs.boss.work(
      name,
      { pollingIntervalSeconds: 1, localConcurrency: queues[name].atOnce ?? 1 },
      async (jobs: { id: string; data: unknown }[]) => {
        for (const job of jobs) {
          try {
            // What the clock starts brings nothing along.
            await services.telemetry.span(name, () => handler(services, (job.data ?? {}) as never), {
              metric: "hirz_job_seconds",
              labels: { job: name },
            });
          } catch (error) {
            services.log.error("A job failed", { job: name, id: job.id, error });
            throw new Error(error instanceof Error ? error.name : "failed");
          }
        }
      },
    );
  }
}
