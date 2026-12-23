import { type RotationKind, rotationKinds } from "@hirz/contracts";
import {
  connections,
  environments,
  inOrganization,
  organizations,
  type Queries,
  rotationRuns,
  rotations,
  secrets,
} from "@hirz/db";
import { type Handle, newName, newPassword, ProviderError, type Rotor, type Turns } from "@hirz/providers";
import { rotationPassword, rotor } from "@hirz/providers/services";
import { and, eq, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { asSystem } from "../../core/as-system";
import type { Context, Services } from "../../core/context";
import { Refusal } from "../../core/errors";
import { inUse } from "../../core/server-people";
import { reasonOf, serviceOf } from "../connections";
import { adminsOf, inform } from "../notices";
import { change } from "../secrets/change";
import { folderAt } from "../secrets/places";

export type RotationRow = typeof rotations.$inferSelect;
type Credential = { fields: Record<string, string> } & (
  | { account: string; password: string }
  | { name: string; handle: Handle }
);
/** The one before, of which only the account is known when we did not make it. */
type Old = { account: string; password?: string | undefined } | { handle: Handle };
type Next =
  | { account: string; password: string }
  | { name: string; before: string[]; handle?: Handle; fields?: Record<string, string> };
/** Everything that is needed to go on from any point. It is stored sealed. */
export type Held = { current?: Credential; old?: Old; next?: Next };
export type Step = NonNullable<typeof rotationRuns.$inferSelect.step>;

const seal = { use: "rotation" };
export const openHeld = async ({ keys }: Services, tx: Queries, { id, orgId, sealed }: RotationRow): Promise<Held> =>
  sealed ? JSON.parse((await keys.openFor(tx, orgId, sealed, { ...seal, id })).toString("utf8")) : {};

const minutes = (count: number) => new Date(Date.now() + count * 60_000);
const free = or(isNull(rotations.busyUntil), lt(rotations.busyUntil, sql`now()`));
const rested = or(isNull(rotations.nextTryAt), lte(rotations.nextTryAt, sql`now()`));
const projectIsThere = sql`exists (select from projects p where p.id = ${rotations.projectId} and p.deleted_at is null and ${inUse(sql`p.org_id`)})`;
const hasWork = or(
  // What was replaced ends on time, also when nothing else happens here any more.
  lte(rotations.oldEndsAt, sql`now()`),
  rotations.removing,
  and(
    projectIsThere,
    isNull(rotations.requestId),
    or(
      isNotNull(rotations.step),
      and(
        isNull(rotations.oldEndsAt),
        or(isNotNull(rotations.askedBy), and(isNull(rotations.pausedAt), lte(rotations.nextAt, sql`now()`))),
      ),
    ),
  ),
);

/** Every minute: whatever has something to do, also when the server that began it was killed. */
export async function dueRotations({ system, jobs }: Services) {
  const rows = await system
    .select({ id: rotations.id })
    .from(rotations)
    .where(and(free, rested, hasWork))
    .limit(1000);
  for (const { id } of rows) await jobs.send(system, "rotations.run", { id });
}

/** One rotation, as far as it can go now. Each step is written down before the next one begins. */
export async function runRotation(services: Services, { id }: { id: string }) {
  const { system } = services;
  const busy = sql`now() + interval '10 minutes'`;
  const [row] = await system
    .update(rotations)
    .set({ busyUntil: busy })
    .where(and(eq(rotations.id, id), free, rested, hasWork))
    .returning();
  if (!row) return;
  const run = new Run(services, row, await openHeld(services, system, row));
  try {
    await run.work();
    await run.save({ busyUntil: null });
  } catch (error) {
    await run.failed(error);
  }
}

class Run {
  #rotor?: Rotor;
  #at: Step = "making";
  constructor(
    readonly services: Services,
    public row: RotationRow,
    readonly held: Held,
  ) {}

  /** Writes down where we are, together with everything needed to go on from here. */
  async save(set: Partial<typeof rotations.$inferInsert>) {
    const { keys, system } = this.services;
    const { id, orgId } = this.row;
    const sealed = await keys.sealFor(system, orgId, JSON.stringify(this.held), { ...seal, id });
    const [row] = await system
      .update(rotations)
      .set({ sealed, ...set })
      .where(eq(rotations.id, id))
      .returning();
    this.row = row ?? this.row;
  }
  async rotor() {
    if (this.#rotor) return this.#rotor;
    const { orgId, connectionId, settings } = this.row;
    const kind = this.row.kind as RotationKind;
    const from = await inOrganization(this.services.app, orgId, async (tx) => {
      const [connection] = await tx.select().from(connections).where(eq(connections.id, connectionId));
      return serviceOf(this.services, tx, connection!);
    });
    this.#rotor = rotor(kind, from, rotationKinds[kind].settings.parse(settings) as never);
    return this.#rotor;
  }
  get accounts() {
    return (this.row.settings as { accounts?: string[] }).accounts ?? [];
  }

  async work() {
    if (this.row.removing) return this.remove();
    if (this.row.oldEndsAt && this.row.oldEndsAt <= new Date()) await this.retire();
    if (!this.row.step) {
      const { askedBy, nextAt, pausedAt, oldEndsAt } = this.row;
      if (oldEndsAt || !(askedBy || (nextAt && nextAt <= new Date() && !pausedAt))) return;
      await this.begin();
    }
    if (this.row.step === "making") await this.make();
    if (this.row.step === "checking") await this.check();
    if (this.row.step === "publishing" && !(await this.publish())) return;
    if (this.row.oldEndsAt && this.row.oldEndsAt <= new Date()) await this.retire();
  }

  /** What is going to be made gets its name here, so it can be found again whatever happens. */
  async begin() {
    const rotor = await this.rotor();
    if (rotor.how === "turns")
      this.held.next = {
        account: this.whoseTurn(rotor),
        password: newPassword(rotationPassword(this.row.kind as RotationKind)?.length),
      };
    else this.held.next = { name: newName({ dash: true }), before: (await rotor.all?.()) ?? [] };
    await this.save({ step: "making", state: "rotating" });
  }
  whoseTurn({ add }: Turns) {
    const [first, second] = this.accounts as [string, string?];
    if (add || !second) return first;
    const now = this.held.current;
    // The first one in the list is the one that was in use before we came.
    return now && "account" in now && now.account === second ? first : second;
  }
  async make() {
    const rotor = await this.rotor();
    const next = this.held.next!;
    if (rotor.how === "turns" && "account" in next) await (rotor.add ?? rotor.set)(next.account, next.password);
    else if (rotor.how === "keys" && "name" in next) {
      // Something of an earlier try whose answer never came.
      for (const handle of next.handle ? [next.handle] : await rotor.find(next.name, next.before))
        await rotor.remove(handle);
      if (next.handle) {
        const { handle: _, fields: __, ...again } = next;
        this.held.next = again;
        await this.save({});
      }
      Object.assign(next, await rotor.make(next.name));
      this.held.next = next;
    }
    await this.save({ step: "checking" });
  }
  async check() {
    this.#at = "checking";
    const rotor = await this.rotor();
    const next = this.held.next!;
    if (rotor.how === "turns" && "account" in next) await rotor.check(next.account, next.password);
    else if (rotor.how === "keys" && "name" in next) {
      await rotor.start?.(next.handle!);
      await rotor.check?.(next.fields!);
    }
    await this.save({ step: "publishing" });
  }
  /** The secrets get it and the old one gets its end, both or neither. */
  async publish() {
    this.#at = "publishing";
    const { row, held, services } = this;
    const rotor = await this.rotor();
    const next = held.next!;
    const made: Credential =
      "account" in next
        ? { ...next, fields: (rotor as Turns).fields(next.account, next.password) }
        : { name: next.name, handle: next.handle!, fields: next.fields! };
    const old = this.replaced(rotor, made);
    const by = row.askedBy ?? "The schedule";
    const who = { id: row.id, name: `Rotation: ${row.name}`, action: "rotations.ran" };
    const { slow = 0 } = rotationKinds[row.kind as RotationKind] as { slow?: number };
    const published = await asSystem(services, row, who, async (ctx) => {
      const { tx } = ctx;
      // Somebody may have asked for another end, or changed the names, while we were busy.
      const [now] = await tx.select().from(rotations).where(eq(rotations.id, row.id)).for("update");
      const [environment] = await tx.select().from(environments).where(eq(environments.id, row.environmentId));
      if (!now || !environment) return;
      const wishes = Object.entries(made.fields).flatMap(([part, value]) => {
        const name = now.names[part];
        return name ? [{ kind: "write" as const, path: now.path, name, ownerId: null, value }] : [];
      });
      const { written } = await change(ctx, environment, wishes, `Rotated by ${row.name}`);
      const ids = written.map(({ secretId }) => secretId);
      if (ids.length)
        await tx
          .update(secrets)
          .set({ managedBy: managed(row.id) })
          .where(inArray(secrets.id, ids));
      const after: Held = { current: made, ...(old && { old }) };
      const [saved] = await tx
        .update(rotations)
        .set({
          sealed: await services.keys.sealFor(tx, row.orgId, JSON.stringify(after), { ...seal, id: row.id }),
          step: null,
          state: old ? "overlap" : "ready",
          askedBy: null,
          cut: false,
          count: now.count + 1,
          rotatedAt: new Date(),
          oldEndsAt: old ? new Date(Date.now() + (now.cut ? 0 : now.overlap * 1000)) : null,
          nextAt: await nextTime(tx, now),
          ...fine,
        })
        .where(eq(rotations.id, row.id))
        .returning();
      await tx.insert(rotationRuns).values({ orgId: row.orgId, rotationId: row.id, by, result: "rotated" });
      const names = wishes.map(({ name }) => name);
      ctx.note({ target: row.name, environment: environment.slug, path: row.path, names, by, cut: now.cut, slow });
      ctx.emit("rotation.done", { ...about(row), environment: environment.slug, names });
      return { saved: saved!, after };
    });
    // The project is gone. The credential waits here in case it is restored.
    if (!published) return false;
    this.row = published.saved;
    this.held.next = undefined;
    Object.assign(this.held, { old: undefined }, published.after);
    if (old) await this.wake(this.row.oldEndsAt!);
    return true;
  }
  replaced(rotor: Rotor, made: Credential): Old | undefined {
    const { current } = this.held;
    if ("handle" in made) return current && "handle" in current ? { handle: current.handle } : undefined;
    const old = current && "account" in current ? current : undefined;
    if ((rotor as Turns).add) return { account: made.account, password: old?.password };
    const account = this.accounts.find((name) => name !== made.account);
    return account === undefined ? undefined : { account, password: old?.password };
  }
  /** From here on only the new one works. */
  async retire() {
    this.#at = "retiring";
    const rotor = await this.rotor();
    const { old, current } = this.held;
    if (old && rotor.how === "keys" && "handle" in old) await rotor.remove(old.handle);
    else if (old && rotor.how === "turns" && "account" in old) {
      if (!rotor.add)
        await rotor.set(old.account, newPassword(rotationPassword(this.row.kind as RotationKind)?.length));
      else if (old.password && rotor.drop) await rotor.drop(old.account, old.password);
      // It had a password that we never knew, and this leaves only ours.
      else if (current && "password" in current) await rotor.set(old.account, current.password);
    }
    this.held.old = undefined;
    const { id, orgId, step } = this.row;
    await this.save({ oldEndsAt: null, state: step ? "rotating" : "ready", ...fine });
    await this.services.system
      .insert(rotationRuns)
      .values({ orgId, rotationId: id, by: "The schedule", result: "retired" });
    this.#at = "making";
  }
  /** Somebody deleted it. What is in the secrets goes on working, and everything else that we made ends. */
  async remove() {
    this.#at = "retiring";
    const { next, old } = this.held;
    if (next && "name" in next) {
      const rotor = await this.rotor();
      if (rotor.how === "keys")
        for (const handle of next.handle ? [next.handle] : await rotor.find(next.name, next.before))
          await rotor.remove(handle);
      this.held.next = undefined;
      await this.save({ step: null });
    }
    if (old && this.row.oldEndsAt && this.row.oldEndsAt > new Date()) return;
    if (old) await this.retire();
    await this.services.system.delete(rotations).where(eq(rotations.id, this.row.id));
  }
  wake = (at: Date) =>
    this.services.jobs.send(this.services.system, "rotations.run", { id: this.row.id }, { startAfter: at });

  async failed(error: unknown) {
    const { services, row } = this;
    if (!(error instanceof ProviderError || error instanceof Refusal))
      services.log.error("A rotation failed", { rotation: row.id, error });
    const step = this.#at;
    const problem = reasonOf(error).slice(0, 500);
    const failures = row.failures + 1;
    const denied = error instanceof ProviderError && error.denied;
    const wait = Math.min(60, 2 ** (failures - 1));
    const again = {
      busyUntil: null,
      state: "failing" as const,
      failures,
      problem,
      nextTryAt: new Date(Math.max(minutes(wait).getTime(), Date.now() + retryAfter(error) * 1000)),
      // One that does not work after a few tries is made again.
      ...(step === "checking" && failures % 3 === 0 && { step: "making" as const }),
    };
    const { rowCount } = await services.system.update(rotations).set(again).where(eq(rotations.id, row.id));
    if (!rowCount) return;
    await this.wake(again.nextTryAt);
    if (failures === 1 || problem !== row.problem)
      await services.system.insert(rotationRuns).values({
        orgId: row.orgId,
        rotationId: row.id,
        by: row.askedBy ?? "The schedule",
        result: "failed",
        step,
        problem,
      });
    if (row.reportedAt || !(denied || failures >= 3)) return;
    await asSystem(
      services,
      row,
      { id: row.id, name: `Rotation: ${row.name}`, action: "rotations.failed" },
      async (ctx) => {
        const { tx } = ctx;
        const reportedAt = new Date();
        await tx.update(rotations).set({ reportedAt }).where(eq(rotations.id, row.id));
        const [environment] = await tx.select().from(environments).where(eq(environments.id, row.environmentId));
        const { name: project, slug } = ctx.project.row;
        const where = environment!.slug;
        ctx.note({ target: row.name, step, problem });
        ctx.emit("rotation.failed", { ...about(row), environment: where, step, problem });
        await inform({ tx, jobs: services.jobs }, row, await adminsOf(tx, row.projectId), {
          kind: "rotation-failed",
          about: `${row.id}/${reportedAt.toISOString()}`,
          data: {
            name: row.name,
            project,
            place: `${project}, ${where}${row.path === "/" ? "" : row.path}`,
            reason: problem,
          },
          page: `/projects/${slug}/rotations`,
        });
      },
    );
  }
}
/** Secrets that something else writes already. */
export async function heldAmong(tx: Queries, folderId: string, names: string[]) {
  const taken = await tx
    .select({ name: secrets.name, managedBy: secrets.managedBy, version: secrets.version })
    .from(secrets)
    .where(
      and(
        eq(secrets.folderId, folderId),
        inArray(secrets.name, names),
        isNull(secrets.ownerId),
        isNull(secrets.deletedAt),
      ),
    );
  const held = taken.find(({ managedBy }) => managedBy);
  if (held)
    throw new Refusal("conflict", `${held.name} is managed by ${held.managedBy!.split(":")[0]} already.`, {
      name: held.name,
    });
  return taken;
}
/** The request was approved. From here on it does what it does on any other path. */
export async function beginApproved(ctx: Context, environmentId: string, id: string) {
  const [row] = await ctx.tx.select().from(rotations).where(eq(rotations.id, id)).for("update");
  const folder = row && !row.removing && (await folderAt(ctx.tx, environmentId, row.path));
  if (!folder) throw new Refusal("not_found", "The rotation or its folder is gone.");
  await heldAmong(ctx.tx, folder.id, Object.values(row.names));
  await ctx.tx.update(rotations).set({ requestId: null }).where(eq(rotations.id, id));
  await ctx.services.jobs.send(ctx.tx, "rotations.run", { id });
}
const about = ({ id, name, kind, path }: RotationRow) => ({ id, name, kind, path });
const retryAfter = (error: unknown) => (error instanceof ProviderError && error.wait) || 0;
export const managed = (id: string) => `rotation:${id}`;
const fine = { problem: null, failures: 0, nextTryAt: null, reportedAt: null };

/** That many days from today at that time of the day, where the organisation is. */
export async function nextTime(tx: Queries, { orgId, days, at }: Pick<RotationRow, "orgId" | "days" | "at">) {
  const { rows } = await tx.execute(
    sql`select (((now() at time zone ${organizations.timeZone})::date + ${days}::int) + ${at}::time) at time zone ${organizations.timeZone} as at
      from ${organizations} where ${organizations.id} = ${orgId}`,
  );
  return new Date((rows[0] as { at: string | Date }).at);
}
