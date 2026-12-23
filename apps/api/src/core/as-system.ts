import { inOrganization, organizations, projects, type Transaction } from "@hirz/db";
import type { Rule } from "@hirz/permissions";
import { eq } from "drizzle-orm";
import { record } from "./audit";
import type { Actor, Context, Services } from "./context";
import { byActor, type Pending, storeEvents } from "./events";

const everything: Rule[] = [{ effect: "allow", actions: ["*"] }];

/**
 * Work the product does itself, in one organisation and one project, inside
 * one transaction. It is written into the audit log under the name of what
 * did it, the same as the work of a person.
 */
export async function asSystem<T>(
  services: Services,
  where: { orgId: string; projectId: string },
  /** Without an action nothing is written down: for looking whether there is work at all. */
  who: { id: string; name: string; action?: string; ip?: string; client?: string },
  work: (ctx: Context) => Promise<T>,
): Promise<T | undefined> {
  const after: (() => Promise<void> | void)[] = [];
  const answer = await inOrganization(services.app, where.orgId, async (tx: Transaction) => {
    const [org] = await tx.select().from(organizations);
    const [row] = await tx.select().from(projects).where(eq(projects.id, where.projectId));
    if (!org || !row || row.deletedAt) return;
    const actor: Actor = {
      kind: "machine",
      principal: { kind: "machine", id: who.id },
      id: who.id,
      name: who.name,
      email: null,
      secondFactor: null,
      limits: null,
      system: true,
    };
    const notes: { target?: string; details: Record<string, unknown> } = { details: {} };
    const pending: Pending[] = [];
    const request = {
      id: crypto.randomUUID(),
      ip: who.ip ?? "0.0.0.0",
      client: who.client ?? "worker",
      headers: new Headers(),
    };
    const ctx: Context = {
      services,
      tx,
      actor,
      org,
      rules: everything,
      can: () => true,
      need: () => true,
      rulesIn: async () => everything,
      openProject: async () => ctx.project,
      project: {
        row,
        rules: everything,
        can: () => true,
        need: () => true,
        keys: services.keys.of(tx, org.id, row.id),
      },
      request,
      note: ({ target, projectId: _, ...details }) => {
        if (target !== undefined) notes.target = target;
        Object.assign(notes.details, details);
      },
      emit: (kind, data) => void pending.push({ kind, data } as Pending),
      after: (step) => void after.push(step),
    };
    const result = await work(ctx);
    if (who.action)
      await record(tx, {
        orgId: org.id,
        projectId: row.id,
        actor,
        action: who.action,
        outcome: "allowed",
        target: notes.target,
        ip: request.ip,
        client: request.client,
        requestId: request.id,
        details: notes.details,
      });
    await storeEvents({ tx, jobs: services.jobs }, { orgId: org.id, projectId: row.id }, byActor(actor), pending);
    return result;
  });
  for (const step of after) await step();
  return answer;
}
