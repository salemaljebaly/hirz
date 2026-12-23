import { policies, requests, secrets, secretVersions } from "@hirz/db";
import { matches } from "@hirz/permissions";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Context } from "../../core/context";
import { Refusal } from "../../core/errors";
import { needNoGainBy } from "./gain";
import { type Environment, folderAt } from "./places";
import { type Applied, applyWishes, openContent, type Wish } from "./store";

export type StoredChange = {
  environmentId: string;
  message: string;
  wishes: Wish[];
  /** Instead of values: a rotation that writes them from then on. */
  rotation?: string;
};
export type Listed = { path: string; name: string; kind: "create" | "update" | "delete" };
export type Outcome = Applied & { requestId: string | null };
const pathOf = (wish: Wish) => (wish.kind === "put" ? wish.place.path : wish.path);

/**
 * Every change to a secret comes through here, whatever asked for it. On a
 * protected path it becomes a request that people have to approve.
 */
export async function change(
  ctx: Context,
  environment: Environment,
  wishes: Wish[],
  message: string,
): Promise<Outcome> {
  await needNoGainBy(ctx, environment, wishes);
  const shared = wishes.filter((w) => w.kind === "put" || !w.ownerId);
  const policy =
    shared.length && !ctx.actor.system
      ? await policyFor(ctx, environment, [...new Set(shared.map(pathOf))])
      : undefined;
  if (!policy) return { ...(await applyWishes(ctx, environment, wishes, message)), requestId: null };
  if (shared.length !== wishes.length)
    throw new Refusal("invalid_request", "Change personal and shared values in separate requests.");
  const exact = await freeze(ctx, environment, wishes);
  const listed = exact.map(
    (w): Listed => ({
      path: pathOf(w),
      name: w.kind === "put" ? w.place.name : w.name,
      kind: w.kind === "delete" ? "delete" : w.kind === "write" && w.expected === 0 ? "create" : "update",
    }),
  );
  const requestId = await ask(ctx, environment, policy, { message, wishes: exact }, listed);
  return { commitId: null, written: [], requestId };
}

function needAsking(ctx: Context) {
  if (!ctx.project.can("requests.create"))
    throw new Refusal("approval_needed", "Changes here need an approval, and you may not ask for one.");
}

/**
 * For work outside that cannot be taken back, and whose result is written here afterwards. On a protected path it says
 * before the work whether the result can be asked for, and that nothing like it waits for a yes already.
 */
export async function needRoomFor(ctx: Context, environment: Environment, path: string, names: string[]) {
  if (ctx.actor.system || !(await policyFor(ctx, environment, [path]))) return;
  needAsking(ctx);
  const waiting = await ctx.tx
    .select({ id: requests.id, summary: requests.summary })
    .from(requests)
    .where(
      and(
        eq(requests.projectId, environment.projectId),
        eq(requests.kind, "change"),
        inArray(requests.status, ["open", "approved"]),
      ),
    );
  const same = waiting.find(({ summary }) => {
    const { environment: slug, changes } = summary as { environment: string; changes: Listed[] };
    return slug === environment.slug && changes.some((one) => one.path === path && names.includes(one.name));
  });
  if (same)
    throw new Refusal("conflict", "A change to these files waits for an approval already.", { request: same.id });
}

/** Puts a change in front of the people who decide about this path. */
export async function ask(
  ctx: Context,
  environment: Environment,
  policy: typeof policies.$inferSelect,
  what: Omit<StoredChange, "environmentId">,
  changes: Listed[],
): Promise<string> {
  needAsking(ctx);
  const id = Bun.randomUUIDv7();
  const keys = await ctx.project.keys();
  const content: StoredChange = { environmentId: environment.id, ...what };
  await ctx.tx.insert(requests).values({
    id,
    orgId: ctx.org.id,
    projectId: ctx.project.row.id,
    policyId: policy.id,
    kind: "change",
    steps: policy.steps,
    requesterKind: ctx.actor.principal.kind,
    requesterId: ctx.actor.principal.id,
    requesterName: ctx.actor.name,
    reason: what.message,
    content: keys.seal(JSON.stringify(content), { request: id }),
    summary: { environment: environment.slug, changes },
    expiresAt: new Date(Date.now() + 30 * 86_400_000),
  });
  const { opened } = await import("../approvals");
  await opened(ctx, id);
  ctx.note({ request: id, policy: policy.name });
  return id;
}

export async function policyFor(ctx: Context, environment: Environment, paths: string[]) {
  const rows = await ctx.tx
    .select()
    .from(policies)
    .where(and(eq(policies.projectId, environment.projectId), eq(policies.kind, "change")))
    .orderBy(policies.id);
  const fitting = rows.filter(
    (p) => p.environments.some((e) => matches(e, environment.slug)) && paths.some((path) => matches(p.path, path)),
  );
  // The strictest one counts when several fit.
  const weight = (p: (typeof rows)[number]) => p.steps.reduce((sum, step) => sum + step.needed, 0);
  return fitting.sort((a, b) => weight(b) - weight(a))[0];
}

/** Deleting or moving a folder, and similar, cannot be written as a request. */
export async function needOpenPath(ctx: Context, environment: Environment, paths: string[]) {
  if (ctx.actor.system) return;
  const policy = await policyFor(ctx, environment, paths);
  if (policy)
    throw new Refusal(
      "approval_needed",
      `This path is protected by the policy "${policy.name}". Change the secrets in it through a request.`,
      { policy: policy.name },
    );
}

/** Renaming an environment would take it out from under the policies that name it. */
export async function needOpenEnvironment(ctx: Context, environment: Environment) {
  const rows = await ctx.tx.select().from(policies).where(eq(policies.projectId, environment.projectId));
  const policy = rows.find((p) => p.environments.some((e) => matches(e, environment.slug)));
  if (policy)
    throw new Refusal("approval_needed", `This environment is protected by the policy "${policy.name}".`, {
      policy: policy.name,
    });
}

/** Writes down exactly what reviewers will see: full content, and the version it replaces. */
async function freeze(ctx: Context, environment: Environment, wishes: Wish[]): Promise<Wish[]> {
  const keys = await ctx.project.keys();
  const result: Wish[] = [];
  for (const wish of wishes) {
    if (wish.kind === "put") {
      result.push(wish);
      continue;
    }
    const folder = await folderAt(ctx.tx, environment.id, wish.path);
    const [row] = folder
      ? await ctx.tx
          .select({ secret: secrets, sealed: secretVersions.sealed })
          .from(secrets)
          .innerJoin(
            secretVersions,
            and(eq(secretVersions.secretId, secrets.id), eq(secretVersions.version, secrets.version)),
          )
          .where(
            and(
              eq(secrets.folderId, folder.id),
              eq(secrets.name, wish.name),
              isNull(secrets.ownerId),
              isNull(secrets.deletedAt),
            ),
          )
      : [];
    if (wish.kind === "delete") {
      if (!row) throw new Refusal("not_found", `${wish.name} was not found.`);
      result.push(wish);
      continue;
    }
    const current = row?.secret.version ?? 0;
    if (wish.expected !== undefined && wish.expected !== current)
      throw new Refusal("conflict", `${wish.name} was changed by somebody else.`, {
        name: wish.name,
        seen: wish.expected,
        current,
      });
    if (!row && wish.value === undefined)
      throw new Refusal("not_found", `${wish.name} does not exist yet, so it needs a value.`);
    const old = row && openContent(keys, row.secret, row.secret.version, row.sealed);
    result.push({
      ...wish,
      expected: current,
      value: wish.value ?? old!.value,
      file: wish.value === undefined ? old!.file : wish.file,
      comment: wish.comment ?? old?.comment,
      metadata: wish.metadata ?? old?.metadata,
      tags: wish.tags ?? row?.secret.tags,
    });
  }
  return result;
}
