import type { Services } from "./core/context";
import type { JobData, JobName } from "./core/jobs";
import { cleanUp } from "./modules/cleanup";
import { remind } from "./modules/reminders";

type Handler<N extends JobName> = (services: Services, data: JobData[N]) => Promise<void>;
const handlers: { [N in JobName]?: Handler<N> } = {
  "secrets.remind": remind,
  "cleanup.run": cleanUp,
};

/** Starts taking jobs. A handler that throws is tried again, later and later, then lands in the dead letters. */
export async function work(services: Services) {
  for (const [name, handler] of Object.entries(handlers) as [JobName, Handler<JobName>][]) {
    await services.jobs.boss.work(
      name,
      { pollingIntervalSeconds: 1 },
      async (jobs: { id: string; data: unknown }[]) => {
        for (const job of jobs) {
          try {
            await handler(services, job.data as never);
          } catch (error) {
            services.log.error("A job failed", { job: name, id: job.id, error });
            throw new Error(error instanceof Error ? error.name : "failed");
          }
        }
      },
    );
  }
}
