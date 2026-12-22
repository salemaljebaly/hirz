import type { Language, WebhookKind } from "@hirz/contracts";
import { webhookSettings } from "@hirz/contracts";
import { eventCounters, inOrganization, outer, projects, webhooks, webhookTries } from "@hirz/db";
import { ProviderError } from "@hirz/providers";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { Services } from "../../core/context";
import { Refusal } from "../../core/errors";
import { openHidden } from "../../core/hidden";
import { eventsAfter, type Shown, showEvent, wanted } from "./read";
import { type Signing, targets } from "./send";

export type WebhookRow = typeof webhooks.$inferSelect;

/** What is sealed: the secret settings, and next to them the keys that sign. */
export async function openWebhook(services: Services, row: WebhookRow) {
  const all = await inOrganization(services.app, row.orgId, (tx) => openHidden(services, tx, row.orgId, row));
  const { signing, ...hidden } = all as { signing?: Signing };
  return { signing, hidden: hidden as Record<string, unknown> };
}
export async function sendTo(services: Services, row: WebhookRow, event: Shown) {
  const { signing, hidden } = await openWebhook(services, row);
  const kind = row.kind as WebhookKind;
  const settings = webhookSettings[kind].parse({ ...row.settings, ...hidden });
  const started = performance.now();
  let error: unknown;
  try {
    await targets[kind](services, settings as never, {
      event,
      signing,
      language: row.language as Language,
      orgId: row.orgId,
    });
  } catch (failure) {
    error = failure;
  }
  await services.system.insert(webhookTries).values({
    orgId: row.orgId,
    webhookId: row.id,
    event: Number(event.id),
    kind: event.kind,
    milliseconds: Math.round(performance.now() - started),
    error: error ? reasonOf(error) : null,
  });
  if (error) throw error;
}
const reasonOf = (error: unknown) =>
  (error instanceof ProviderError || error instanceof Refusal ? error.message : "It failed on our side.").slice(0, 300);

/**
 * Sends the events one by one in their order. One that is not taken stops
 * everything behind it, and the next try comes later and later, up to a
 * quarter of an hour. The place in the list moves on only after a yes.
 */
async function deliverTo(services: Services, id: string) {
  const { system } = services;
  const hold = { busyUntil: sql`now() + interval '2 minutes'` };
  const free = or(isNull(webhooks.busyUntil), lt(webhooks.busyUntil, sql`now()`));
  const [row] = await system
    .update(webhooks)
    .set(hold)
    .where(and(eq(webhooks.id, id), isNull(webhooks.pausedAt), free))
    .returning();
  if (!row) return;
  try {
    const [project] = await system.select().from(projects).where(eq(projects.id, row.projectId));
    if (!project || project.deletedAt) return;
    let position = row.position;
    /** Fails when a person moved the place meanwhile, or paused it. Then what they said counts. */
    const move = async (to: number, more = {}) => {
      const from = position;
      position = to;
      const [moved] = await system
        .update(webhooks)
        .set({ ...hold, position: to, ...more })
        .where(and(eq(webhooks.id, id), eq(webhooks.position, from)))
        .returning({ pausedAt: webhooks.pausedAt });
      return !!moved && !moved.pausedAt;
    };
    for (let round = 0; round < 200; round++) {
      const rows = await eventsAfter(system, row.projectId, position, 100);
      if (!rows.length) return;
      for (const one of rows) {
        const event = wanted(one, row);
        if (!event) continue;
        await sendTo(services, row, showEvent(event, project));
        const good = { sentAt: new Date(), failingSince: null, failures: 0, nextTryAt: null, lastError: null };
        if (!(await move(one.number, good))) return;
      }
      const last = rows.at(-1)!.number;
      if (last !== position && !(await move(last))) return;
    }
  } catch (error) {
    const wait = error instanceof ProviderError ? error.wait : undefined;
    const seconds = Math.min(900, wait ?? 30 * 2 ** Math.min(row.failures, 5));
    await system
      .update(webhooks)
      .set({
        failingSince: sql`coalesce(${webhooks.failingSince}, now())`,
        failures: sql`${webhooks.failures} + 1`,
        nextTryAt: sql`now() + make_interval(secs => ${seconds})`,
        lastError: reasonOf(error),
      })
      .where(eq(webhooks.id, id));
    services.log.warn("An event could not be delivered", { webhook: id, error });
  } finally {
    await system.update(webhooks).set({ busyUntil: null }).where(eq(webhooks.id, id));
  }
}

const due = (projectId?: string) =>
  and(
    isNull(webhooks.pausedAt),
    or(isNull(webhooks.nextTryAt), lt(webhooks.nextTryAt, sql`now()`)),
    projectId ? eq(webhooks.projectId, projectId) : undefined,
    sql`exists (select from ${eventCounters} c where c.project_id = ${outer(webhooks.projectId)} and c.last > ${outer(webhooks.position)})`,
  );
export async function deliverWebhooks(services: Services, { projectId }: { projectId?: string }) {
  // An event that is stored while a sender is just leaving would wait for a minute, so there is a second look.
  for (let round = 0; round < 5; round++) {
    const rows = await services.system.select({ id: webhooks.id }).from(webhooks).where(due(projectId));
    if (!rows.length) return;
    // One slow receiver does not hold the others up.
    await Promise.all(rows.map(({ id }) => deliverTo(services, id)));
  }
}
