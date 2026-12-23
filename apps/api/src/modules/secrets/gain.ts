import { type environments, folders, secrets } from "@hirz/db";
import type { Action, Place } from "@hirz/permissions";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Context } from "../../core/context";
import { Refusal } from "../../core/errors";
import type { Wish } from "./store";

/** What somebody may do with a folder without there being a secret in it. */
const inFolders: Action[] = ["dynamic.lease", "dynamic.manage", "rotations.manage", "decoys.manage"];

/**
 * Rights hang on where something is, on its name and on its tags. Whoever may
 * change those must not open for themselves what was closed to them, and the
 * older values come along.
 */
export function needNoGain(ctx: Context, from: Place, to: Place, actions: Action[] = ["secrets.read"]) {
  if (ctx.actor.system) return;
  const { can } = ctx.project;
  const action = actions.find((one) => can(one, to) && !can(one, from));
  if (action)
    throw new Refusal(
      "not_allowed",
      `This would give you a right that you do not have on ${from.name ?? `${from.environment}:${from.path}`}: ${action}.`,
      { action, environment: from.environment, path: from.path, name: from.name },
    );
}

/** The same for every secret and every folder in a part of an environment that gets another address. */
export async function needNoGainIn(
  ctx: Context,
  environment: Pick<typeof environments.$inferSelect, "id" | "slug">,
  paths: { id: string; path: string }[],
  to: (path: string) => { environment: string; path: string },
) {
  if (!paths.length) return;
  for (const { path } of paths) needNoGain(ctx, { environment: environment.slug, path }, to(path), inFolders);
  const rows = await ctx.tx
    .select({ name: secrets.name, tags: secrets.tags, path: folders.path })
    .from(secrets)
    .innerJoin(folders, eq(folders.id, secrets.folderId))
    .where(
      and(
        isNull(secrets.deletedAt),
        inArray(
          secrets.folderId,
          paths.map(({ id }) => id),
        ),
      ),
    );
  for (const { path, ...rest } of rows)
    needNoGain(ctx, { environment: environment.slug, path, ...rest }, { ...to(path), ...rest });
}

/** For what is about to be written: another name, other tags, or an older place. */
export async function needNoGainBy(ctx: Context, environment: { id: string; slug: string }, wishes: Wish[]) {
  const writes = wishes.flatMap((w) => (w.kind === "write" && !w.ownerId && (w.newName || w.tags) ? [w] : []));
  const puts = wishes.flatMap((w) => (w.kind === "put" ? [w] : []));
  if (ctx.actor.system || !(writes.length || puts.length)) return;
  const find = (which: ReturnType<typeof and>) =>
    ctx.tx
      .select({ id: secrets.id, name: secrets.name, tags: secrets.tags, path: folders.path })
      .from(secrets)
      .innerJoin(folders, eq(folders.id, secrets.folderId))
      .where(and(eq(secrets.environmentId, environment.id), which));
  const key = (path: string, name: string) => `${path}\n${name}`;
  const named = writes.length
    ? await find(
        and(
          isNull(secrets.deletedAt),
          isNull(secrets.ownerId),
          inArray(
            secrets.name,
            writes.map((w) => w.name),
          ),
        ),
      )
    : [];
  const byName = new Map(named.map((row) => [key(row.path, row.name), row]));
  for (const wish of writes) {
    const row = byName.get(key(wish.path, wish.name));
    if (!row) continue;
    const { id: _, ...from } = { ...row, environment: environment.slug };
    needNoGain(ctx, from, { ...from, name: wish.newName ?? row.name, tags: wish.tags ?? row.tags });
  }
  // One that was deleted counts with the place it had last.
  const byId = new Map(
    (puts.length
      ? await find(
          inArray(
            secrets.id,
            puts.map((w) => w.secretId),
          ),
        )
      : []
    ).map((row) => [row.id, row]),
  );
  for (const { secretId, place } of puts) {
    const row = byId.get(secretId);
    if (!row) continue;
    const { id: _, ...from } = { ...row, environment: environment.slug };
    needNoGain(ctx, from, { environment: environment.slug, path: place.path, name: place.name, tags: place.tags });
  }
}
