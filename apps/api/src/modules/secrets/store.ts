import { fingerprint } from "@hirz/crypto";
import {
  commitChanges,
  commits,
  environments,
  folders,
  type Place,
  type Reminder,
  type SecretFile,
  secrets,
  secretVersions,
  type Transaction,
} from "@hirz/db";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { Context } from "../../core/context";
import { Refusal } from "../../core/errors";
import type { ProjectKeys } from "../../core/keys";
import { needRoom } from "../billing/size";
import { wakeSyncs } from "../syncs/engine";
import { type Environment, type Folder, makeFolder } from "./places";
import { checkRules } from "./rules";

/** Of a file the value is its bytes in base64. */
export type Content = {
  value: string;
  file?: { name: string } | undefined;
  comment?: string;
  metadata?: Record<string, string>;
};
export type SecretRow = typeof secrets.$inferSelect;

/** One wish in a commit. All of them happen, or none. */
export type Wish =
  | {
      kind: "write";
      path: string;
      name: string;
      ownerId: string | null;
      newName?: string | undefined;
      expected?: number | undefined;
      value?: string | undefined;
      /** Goes with a value: one without it is text. */
      file?: { name: string } | undefined;
      comment?: string | undefined;
      metadata?: Record<string, string> | undefined;
      tags?: string[] | undefined;
      reminder?: Reminder | null | undefined;
    }
  | { kind: "delete"; path: string; name: string; ownerId: string | null }
  /** Puts a secret at a place with the content of one of its versions. Used to go back in time. */
  | { kind: "put"; secretId: string; place: Place };

export type Applied = {
  commitId: string | null;
  written: { name: string; version: number; secretId: string }[];
};

/** What a list tells about a file without opening it. */
export const fileOf = ({ value, file }: Content): SecretFile | null =>
  file ? { name: file.name, size: Buffer.byteLength(value, "base64") } : null;

const placeOf = (row: { environmentId: string; id: string }, version: number) => ({
  environment: row.environmentId,
  secret: row.id,
  version,
});
export function sealContent(
  keys: ProjectKeys,
  row: { environmentId: string; id: string },
  version: number,
  content: Content,
) {
  return {
    sealed: keys.seal(JSON.stringify(content), placeOf(row, version)),
    fingerprint: fingerprint(keys.fingerprintKey, content.value),
  };
}
export function openContent(
  keys: Pick<ProjectKeys, "open">,
  row: { environmentId: string; id: string },
  version: number,
  sealed: Buffer,
): Content {
  return JSON.parse(keys.open(sealed, placeOf(row, version)).toString("utf8"));
}

const nextDay = (days: number, timeZone: string) => {
  const date = new Date(Date.now() + days * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
};

/**
 * The only way a secret changes. It takes the environment's lock, writes one
 * commit with every change, and seals each new value. Callers check who may
 * do what; `change.ts` checks whether an approval is needed first.
 */
export async function applyWishes(
  ctx: Context,
  environment: Environment,
  wishes: Wish[],
  message: string,
): Promise<Applied> {
  const { tx } = ctx;
  const keys = await ctx.project.keys();
  await tx.select({ id: environments.id }).from(environments).where(eq(environments.id, environment.id)).for("update");

  const paths = [...new Set(wishes.map((w) => (w.kind === "put" ? w.place.path : w.path)))];
  const at = new Map<string, Folder>();
  for (const path of paths) at.set(path, await makeFolder(tx, environment, path));

  const live = await tx
    .select()
    .from(secrets)
    .where(
      and(
        inArray(
          secrets.folderId,
          [...at.values()].map((f) => f.id),
        ),
        isNull(secrets.deletedAt),
        ...(wishes.length < 200
          ? [
              or(
                ...wishes.map((w) =>
                  w.kind === "put"
                    ? eq(secrets.id, w.secretId)
                    : inArray(secrets.name, [w.name, w.kind === "write" ? (w.newName ?? w.name) : w.name]),
                ),
              ),
            ]
          : []),
      ),
    );
  const keyOf = (folderId: string, name: string, ownerId: string | null) => `${folderId}\n${name}\n${ownerId ?? ""}`;
  const byName = new Map(live.map((row) => [keyOf(row.folderId, row.name, row.ownerId), row]));
  const pathOf = new Map([...at.values()].map((f) => [f.id, f.path]));
  const show = (row: SecretRow): Place => ({
    folderId: row.folderId,
    path: pathOf.get(row.folderId) ?? "/",
    name: row.name,
    version: row.version,
    tags: row.tags,
  });

  const latest = new Map<string, Buffer>();
  const ids = live.map((row) => row.id);
  if (ids.length) {
    const rows = await tx
      .select({ id: secrets.id, sealed: secretVersions.sealed })
      .from(secrets)
      .innerJoin(
        secretVersions,
        and(eq(secretVersions.secretId, secrets.id), eq(secretVersions.version, secrets.version)),
      )
      .where(inArray(secrets.id, ids));
    for (const row of rows) latest.set(row.id, row.sealed);
  }

  const { projectId, orgId, id: environmentId } = environment;
  const commitId = Bun.randomUUIDv7();
  const inserts: (typeof secrets.$inferInsert)[] = [];
  const updates: { id: string; set: Partial<typeof secrets.$inferInsert> }[] = [];
  const versions: (typeof secretVersions.$inferInsert)[] = [];
  const changes: (typeof commitChanges.$inferInsert)[] = [];
  const written: Applied["written"] = [];
  const touched = new Set<string>();
  const checks: { path: string; name: string; value: string; tags: string[]; secretId: string }[] = [];

  for (const wish of wishes) {
    if (wish.kind === "put") {
      await put(wish);
      continue;
    }
    const folder = at.get(wish.path)!;
    const key = keyOf(folder.id, wish.name, wish.ownerId);
    const row = byName.get(key);
    if (touched.has(key)) throw new Refusal("invalid_request", `${wish.name} is in the request twice.`);
    touched.add(key);
    if (wish.kind === "delete") {
      if (!row) throw new Refusal("not_found", `${wish.name} was not found.`);
      notManaged(ctx, row);
      updates.push({ id: row.id, set: { deletedAt: new Date(), updatedAt: new Date() } });
      changes.push({
        orgId,
        commitId,
        secretId: row.id,
        ownerId: row.ownerId,
        before: show(row),
        after: null,
      });
      written.push({ name: row.name, version: row.version, secretId: row.id });
      byName.delete(key);
      continue;
    }
    if (wish.expected !== undefined && wish.expected !== (row?.version ?? 0)) {
      throw new Refusal("conflict", `${wish.name} was changed by somebody else. Look at the new version first.`, {
        name: wish.name,
        seen: wish.expected,
        current: row?.version ?? 0,
      });
    }
    const name = wish.newName ?? wish.name;
    if (name !== wish.name) {
      const other = keyOf(folder.id, name, wish.ownerId);
      if (byName.has(other) || touched.has(other))
        throw new Refusal("already_exists", `${name} already exists in this folder.`);
    }
    if (!row && wish.value === undefined)
      throw new Refusal("not_found", `${wish.name} does not exist yet, so it needs a value.`);
    const old = row ? openContent(keys, row, row.version, latest.get(row.id)!) : undefined;
    const content: Content = { value: wish.value ?? old!.value };
    const file = wish.value === undefined ? old?.file : wish.file;
    if (file) content.file = { name: file.name };
    const comment = wish.comment ?? old?.comment;
    const metadata = wish.metadata ?? old?.metadata;
    if (comment) content.comment = comment;
    if (metadata && Object.keys(metadata).length) content.metadata = metadata;
    const tags = wish.tags ? [...new Set(wish.tags)].sort() : (row?.tags ?? []);
    if (row && wish.value !== undefined && wish.value !== old!.value) notManaged(ctx, row);
    const same =
      row &&
      old &&
      name === row.name &&
      content.value === old.value &&
      content.file?.name === old.file?.name &&
      (content.comment ?? "") === (old.comment ?? "") &&
      JSON.stringify(content.metadata ?? {}) === JSON.stringify(old.metadata ?? {}) &&
      JSON.stringify(tags) === JSON.stringify(row.tags);
    const reminder =
      wish.reminder === undefined
        ? {}
        : {
            reminder: wish.reminder,
            remindOn: wish.reminder ? nextDay(wish.reminder.everyDays, ctx.org.timeZone) : null,
          };
    if (same) {
      if (wish.reminder !== undefined) updates.push({ id: row.id, set: reminder });
      written.push({ name, version: row.version, secretId: row.id });
      continue;
    }
    const id = row?.id ?? Bun.randomUUIDv7();
    const version = row ? row.version + 1 : 1;
    const next: SecretRow = { ...(row ?? blank(id, folder)), id, name, version, tags };
    checks.push({ path: wish.path, name, value: content.value, tags, secretId: id });
    // A changed value starts its reminder again.
    const again =
      row?.reminder && wish.reminder === undefined && wish.value !== undefined
        ? { remindOn: nextDay(row.reminder.everyDays, ctx.org.timeZone) }
        : {};
    if (row)
      updates.push({
        id,
        set: { name, version, tags, file: fileOf(content), updatedAt: new Date(), ...again, ...reminder },
      });
    else
      inserts.push({
        id,
        orgId,
        projectId,
        environmentId,
        folderId: folder.id,
        name,
        ownerId: wish.ownerId,
        version,
        tags,
        file: fileOf(content),
        ...reminder,
      });
    versions.push({
      orgId,
      projectId,
      secretId: id,
      version,
      commitId,
      ...sealContent(keys, { environmentId, id }, version, content),
    });
    changes.push({
      orgId,
      commitId,
      secretId: id,
      ownerId: wish.ownerId,
      before: row ? show(row) : null,
      after: show(next),
    });
    written.push({ name, version, secretId: id });
    byName.delete(key);
    byName.set(keyOf(folder.id, name, wish.ownerId), next);
    touched.add(keyOf(folder.id, name, wish.ownerId));
  }

  function blank(id: string, folder: Folder): SecretRow {
    return {
      id,
      orgId,
      projectId,
      environmentId,
      folderId: folder.id,
      name: "",
      ownerId: null,
      version: 0,
      tags: [],
      reminder: null,
      remindOn: null,
      managedBy: null,
      file: null,
      lastReadAt: null,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  }

  async function put(wish: Extract<Wish, { kind: "put" }>) {
    const [row] = await tx
      .select()
      .from(secrets)
      .where(and(eq(secrets.id, wish.secretId), eq(secrets.environmentId, environmentId)));
    const [source] = await tx
      .select()
      .from(secretVersions)
      .where(and(eq(secretVersions.secretId, wish.secretId), eq(secretVersions.version, wish.place.version)));
    if (!row || !source)
      throw new Refusal("not_found", `${wish.place.name} can no longer be restored: that version was cleaned up.`);
    const folder = at.get(wish.place.path)!;
    const before = row.deletedAt ? null : { ...show(row), path: (await pathOfFolder(tx, row.folderId)) ?? "/" };
    const [last] = await tx
      .select({ version: sql<number>`max(${secretVersions.version})::int` })
      .from(secretVersions)
      .where(eq(secretVersions.secretId, row.id));
    const version = (last?.version ?? row.version) + 1;
    const content = openContent(keys, row, source.version, source.sealed);
    const set = {
      name: wish.place.name,
      folderId: folder.id,
      tags: wish.place.tags,
      file: fileOf(content),
      version,
      deletedAt: null,
      updatedAt: new Date(),
    };
    updates.push({ id: row.id, set });
    versions.push({
      orgId,
      projectId,
      secretId: row.id,
      version,
      commitId,
      ...sealContent(keys, row, version, content),
    });
    changes.push({
      orgId,
      commitId,
      secretId: row.id,
      ownerId: row.ownerId,
      before,
      after: {
        folderId: folder.id,
        path: wish.place.path,
        name: wish.place.name,
        version,
        tags: wish.place.tags,
      },
    });
    written.push({ name: wish.place.name, version, secretId: row.id });
  }

  if (checks.length) await checkRules(ctx, environment, checks, keys);
  if (!changes.length) {
    for (const { id, set } of updates) await tx.update(secrets).set(set).where(eq(secrets.id, id));
    return { commitId: null, written };
  }
  await writeCommit(ctx, environment, commitId, message);
  // Names are freed before they are taken, so two secrets can swap names in one commit.
  const freed = updates.filter((u) => u.set.deletedAt || u.set.name || u.set.folderId).map((u) => u.id);
  if (freed.length > 1)
    await tx
      .update(secrets)
      .set({ deletedAt: new Date() })
      .where(and(inArray(secrets.id, freed), isNull(secrets.deletedAt)));
  for (const { id, set } of updates)
    await tx
      .update(secrets)
      .set(freed.length > 1 && !set.deletedAt && freed.includes(id) ? { ...set, deletedAt: null } : set)
      .where(eq(secrets.id, id));
  await needRoom(ctx.services, tx, ctx.org, "secrets", inserts.length);
  for (const part of chunks(inserts)) await tx.insert(secrets).values(part);
  for (const part of chunks(versions)) await tx.insert(secretVersions).values(part);
  for (const part of chunks(changes)) await tx.insert(commitChanges).values(part);
  return { commitId, written };
}

async function pathOfFolder(tx: Transaction, id: string) {
  return (await tx.select({ path: folders.path }).from(folders).where(eq(folders.id, id)))[0]?.path;
}

/** The environment has to be locked by the caller. */
export async function writeCommit(
  ctx: Context,
  environment: Pick<Environment, "id" | "slug" | "orgId" | "projectId">,
  id: string,
  message: string,
) {
  const [last] = await ctx.tx
    .select({ number: commits.number })
    .from(commits)
    .where(eq(commits.environmentId, environment.id))
    .orderBy(desc(commits.number))
    .limit(1);
  await ctx.tx.insert(commits).values({
    id,
    orgId: environment.orgId,
    projectId: environment.projectId,
    environmentId: environment.id,
    number: (last?.number ?? 0) + 1,
    message,
    actorKind: ctx.actor.kind,
    actorId: ctx.actor.id,
    actorName: ctx.actor.name,
  });
  ctx.emit("secrets.changed", () => changesIn(ctx, environment, id));
  await wakeSyncs(ctx, environment);
}

const listed = 200;
/** What a commit did to the shared secrets. Personal values of somebody are nobody's business. */
async function changesIn(ctx: Context, environment: Pick<Environment, "slug">, commitId: string) {
  const [commit] = await ctx.tx.select().from(commits).where(eq(commits.id, commitId));
  const rows = await ctx.tx
    .select({ before: commitChanges.before, after: commitChanges.after })
    .from(commitChanges)
    .where(and(eq(commitChanges.commitId, commitId), isNull(commitChanges.ownerId)));
  if (!commit || !rows.length) return;
  const changes = rows.map(({ before, after }) => {
    const { name, path } = (after ?? before)!;
    const moved = !!before && !!after && (before.name !== name || before.path !== path);
    const change = !before ? "created" : !after ? "deleted" : moved ? "moved" : "updated";
    return { name, path, change, ...(moved && { from: { name: before.name, path: before.path } }) } as const;
  });
  changes.sort((a, b) => (`${a.path}/${a.name}` < `${b.path}/${b.name}` ? -1 : 1));
  return {
    environment: environment.slug,
    commit: { id: commit.id, number: commit.number, message: commit.message },
    changes: changes.slice(0, listed),
    more: Math.max(0, changes.length - listed),
  };
}

function notManaged(ctx: Context, row: SecretRow) {
  if (row.managedBy && !ctx.actor.system)
    throw new Refusal(
      "protected",
      byWhom(row.name, row.managedBy),
      isDecoy(row.managedBy) ? {} : { managedBy: row.managedBy },
    );
}
export const isDecoy = (managedBy: string | null) => !!managedBy?.startsWith("decoy:");
/** A decoy is not given away to whoever asks why it cannot be changed. */
export const byWhom = (name: string, managedBy: string) =>
  isDecoy(managedBy)
    ? `${name} cannot be changed by hand.`
    : `${name} is managed by ${managedBy.split(":")[0]}, so it is changed there.`;
export function* chunks<T>(items: T[], size = 500) {
  for (let i = 0; i < items.length; i += size) yield items.slice(i, i + size);
}
