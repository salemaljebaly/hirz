import { type AnswerInput, contract } from "@hirz/contracts";
import { fingerprint, sha256 } from "@hirz/crypto";
import {
  commitChanges,
  commits,
  environments,
  folders,
  imports,
  outer,
  type Place,
  secrets,
  secretVersions,
  tags,
  validationRules,
} from "@hirz/db";
import type { Action, Place as Where } from "@hirz/permissions";
import { and, asc, desc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { refuse } from "../../core/access";
import type { Context } from "../../core/context";
import { done, notFound, Refusal } from "../../core/errors";
import { Answers, Ready } from "../../core/ready";
import type { Api } from "../../core/server";
import { wakeSyncs } from "../syncs/engine";
import { change, needOpenPath, type Outcome } from "./change";
import { needNoGain, needNoGainIn } from "./gain";
import {
  type Environment,
  environmentOf,
  folderAt,
  inFolderTree,
  isInside,
  makeFolder,
  makersIn,
  moveMakers,
  needFolder,
  stampsOf,
} from "./places";
import { type Found, mine, Reader, secretsIn, seen } from "./read";
import { pattern } from "./rules";
import { byWhom, type Content, fileOf, isDecoy, openContent, type Wish, writeCommit } from "./store";

type ShownSecret = AnswerInput<typeof contract.secrets.get>;
const placeOf = (row: Found): Where => ({
  environment: row.environment,
  path: row.path,
  name: row.name,
  tags: row.tags,
});

async function show(
  ctx: Context,
  reader: Reader,
  row: Found,
  options: { reveal: boolean; resolve: boolean; words?: boolean },
): Promise<ShownSecret> {
  const readable = ctx.project.can("secrets.read", placeOf(row));
  // The words are sealed with the value, so whoever may not read it does not get them.
  const content = readable && (options.reveal || options.words) ? await reader.content(row) : null;
  return {
    id: row.id,
    name: row.name,
    path: row.path,
    environment: row.environment,
    version: row.version,
    tags: row.tags,
    personal: !!row.ownerId,
    value: content && options.reveal ? (options.resolve ? await reader.value(row) : content.value) : null,
    comment: content && (content.comment ?? ""),
    metadata: content && (content.metadata ?? {}),
    reminder: row.reminder,
    // Whoever is not meant to know that it is a decoy does not learn it here.
    managedBy: isDecoy(row.managedBy) && !ctx.project.can("decoys.manage", placeOf(row)) ? null : row.managedBy,
    file: row.file,
    from: row.from,
    updatedAt: row.updatedAt.toISOString(),
  };
}
const visible = (ctx: Context, rows: Found[], action: Action = "secrets.list") =>
  rows.filter((row) => ctx.project.can(action, placeOf(row)));

const written = (outcome: Outcome) => ({
  commit: outcome.commitId,
  request: outcome.requestId,
  secrets: outcome.written.map(({ name, version }) => ({ name, version })),
});

/** Rights are checked on each secret, with the tags it has now and the ones it would get. */
async function needEach(
  ctx: Context,
  action: Action,
  environment: Environment,
  path: string,
  names: string[],
  owner: string | null,
  newTags?: Map<string, string[] | undefined>,
) {
  const folder = await folderAt(ctx.tx, environment.id, path);
  const rows = folder
    ? await ctx.tx
        .select({ name: secrets.name, tags: secrets.tags })
        .from(secrets)
        .where(
          and(
            eq(secrets.folderId, folder.id),
            isNull(secrets.deletedAt),
            owner ? eq(secrets.ownerId, owner) : isNull(secrets.ownerId),
          ),
        )
    : [];
  const current = new Map(rows.map((r) => [r.name, r.tags]));
  for (const name of names) {
    for (const set of [current.get(name) ?? [], newTags?.get(name)]) {
      if (set && !ctx.project.can(action, { environment: environment.slug, path, name, tags: set }))
        refuse(action, { environment: environment.slug, path, name });
    }
  }
}

/** A loop is found when it is written, not later by the application that reads it. */
async function refuseLoops(ctx: Context, environment: Environment, path: string, names: string[]) {
  const reader = new Reader(ctx, { personal: false, check: false });
  for (const name of names) {
    const row = (await reader.folder(environment, path)).get(name);
    if (!row) continue;
    try {
      await reader.value(row);
    } catch (error) {
      if (error instanceof Refusal && error.code === "reference_loop") throw error;
      if (!(error instanceof Refusal)) throw error;
    }
  }
}

const personalOwner = (ctx: Context, personal: boolean) => {
  if (!personal) return null;
  const me = mine(ctx);
  if (!me) throw new Refusal("not_allowed", "Personal values belong to a person who is signed in as themselves.");
  return me;
};

/** Writes shared secrets for a module that knows what they are, with the rights and the approvals of any other change. */
export async function writeShared(
  ctx: Context,
  environment: Environment,
  path: string,
  list: { name: string; value?: string | undefined; file?: { name: string } | undefined }[],
  message: string,
) {
  const names = list.map(({ name }) => name);
  await needEach(ctx, "secrets.write", environment, path, names, null);
  ctx.note({ target: `${environment.slug}:${path}`, names, count: names.length });
  const wishes = list.map((one): Wish => ({ ...one, kind: "write", path, ownerId: null }));
  return written(await change(ctx, environment, wishes, message));
}

export function secretsModule(api: Api) {
  const answers = new Answers();
  api.group("secrets", contract.secrets, {
    list: async (ctx, { query }) => {
      const { actor, project } = ctx;
      // The stamps come first. What changes after that is in an answer too early, and never too late.
      const stamps = await stampsOf(ctx);
      const { environment: asked } = query;
      const target = `${stamps.find(({ id, slug }) => id === asked || slug === asked)?.slug ?? asked}:${query.path}`;
      const name = sha256(
        JSON.stringify([project.row.id, stamps, query, project.rules, actor.limits, query.personal && mine(ctx)]),
      );
      const known = answers.get(name);
      if (known) {
        ctx.note({ target, revealed: query.reveal, count: known.count });
        return known.answer;
      }
      const environment = await environmentOf(ctx, query.environment);
      const reader = new Reader(ctx, { personal: query.personal, check: true });
      const rows =
        query.resolve && !query.recursive
          ? [...(await reader.folder(environment, query.path)).values()].sort((a, b) => (a.name < b.name ? -1 : 1))
          : await secretsIn(ctx, environment, query.path, query);
      if (!rows.length && !(await folderAt(ctx.tx, environment.id, query.path)))
        throw notFound(`The folder ${query.path}`);
      const shown = visible(ctx, rows).filter((r) => !query.tag || r.tags.includes(query.tag));
      const items = [];
      for (const row of shown) items.push(await show(ctx, reader, row, query));
      if (query.reveal) seen(ctx, shown);
      ctx.note({
        target,
        revealed: query.reveal,
        count: items.length,
      });
      const state = items.map((i) =>
        query.resolve ? [i.name, i.version, i.value] : [i.id, i.name, i.version, i.tags, i.value === null],
      );
      const etag = sha256(JSON.stringify([ctx.project.row.id, state])).slice(0, 32);
      const answer = new Ready(JSON.stringify(contract.secrets.list.response.parse({ items, etag })), etag);
      answers.set(name, answer, items.length);
      return answer;
    },
    get: async (ctx, { params, query }) => {
      const environment = await environmentOf(ctx, query.environment);
      const reader = new Reader(ctx, { personal: query.personal, check: true });
      const row = query.resolve
        ? await reader.named(environment, query.path, params.name)
        : (
            await secretsIn(ctx, environment, query.path, {
              personal: query.personal,
              name: params.name,
            })
          )[0];
      if (!row || !ctx.project.can("secrets.list", placeOf(row))) throw notFound(params.name);
      if (query.reveal && !ctx.project.can("secrets.read", placeOf(row))) refuse("secrets.read", placeOf(row));
      ctx.note({
        target: `${environment.slug}:${query.path === "/" ? "" : query.path}/${params.name}`,
        revealed: query.reveal,
        version: query.version ?? row.version,
      });
      if (query.version && query.version !== row.version) {
        const [old] = await ctx.tx
          .select()
          .from(secretVersions)
          .where(and(eq(secretVersions.secretId, row.id), eq(secretVersions.version, query.version)));
        if (!old) throw notFound(`Version ${query.version} of ${params.name}`);
        return show(ctx, reader, { ...row, version: old.version, sealed: old.sealed }, { ...query, words: true });
      }
      if (query.reveal) seen(ctx, [row]);
      return show(ctx, reader, row, { ...query, words: true });
    },
    write: async (ctx, { body }) => {
      const environment = await environmentOf(ctx, body.environment);
      const ownerId = personalOwner(ctx, body.personal);
      const names = body.secrets.flatMap((s) => [s.name, ...(s.newName ? [s.newName] : [])]);
      const newTags = new Map(body.secrets.map((s) => [s.newName ?? s.name, s.tags]));
      await needEach(ctx, "secrets.write", environment, body.path, names, ownerId, newTags);
      await knownTags(
        ctx,
        body.secrets.flatMap((s) => s.tags ?? []),
      );
      const wishes: Wish[] = body.secrets.map(({ version, ...s }) => ({
        ...s,
        kind: "write",
        path: body.path,
        ownerId,
        expected: version,
      }));
      ctx.note({
        target: `${environment.slug}:${body.path}`,
        names: names.slice(0, 50),
        count: body.secrets.length,
        personal: body.personal,
      });
      const outcome = await change(ctx, environment, wishes, body.message);
      const linked = body.secrets.filter((s) => s.value?.includes("${")).map((s) => s.newName ?? s.name);
      if (linked.length && outcome.commitId && !ownerId) await refuseLoops(ctx, environment, body.path, linked);
      return written(outcome);
    },
    delete: async (ctx, { body }) => {
      const environment = await environmentOf(ctx, body.environment);
      const ownerId = personalOwner(ctx, body.personal);
      await needEach(ctx, "secrets.delete", environment, body.path, body.names, ownerId);
      ctx.note({
        target: `${environment.slug}:${body.path}`,
        names: body.names.slice(0, 50),
        count: body.names.length,
      });
      return written(
        await change(
          ctx,
          environment,
          body.names.map((name) => ({ kind: "delete", path: body.path, name, ownerId })),
          body.message,
        ),
      );
    },
    move: async (ctx, { body }) => {
      const from = await environmentOf(ctx, body.environment);
      const to = await environmentOf(ctx, body.to.environment);
      if (from.id === to.id && body.path === body.to.path)
        throw new Refusal("invalid_request", "They are already there.");
      // Moving reads the value, takes it away here and writes it there.
      await needEach(ctx, "secrets.read", from, body.path, body.names, null);
      await needEach(ctx, "secrets.delete", from, body.path, body.names, null);
      await needEach(ctx, "secrets.write", to, body.to.path, body.names, null);
      await needOpenPath(ctx, from, [body.path]);
      await needOpenPath(ctx, to, [body.to.path]);
      const rows = (await secretsIn(ctx, from, body.path)).filter((r) => body.names.includes(r.name));
      const missing = body.names.filter((n) => !rows.some((r) => r.name === n));
      if (missing.length) throw notFound(missing.join(", "));
      const there = new Set((await secretsIn(ctx, to, body.to.path)).map((r) => r.name));
      const taken = rows.filter((r) => there.has(r.name));
      if (taken.length && !body.overwrite)
        throw new Refusal("already_exists", `${taken.map((r) => r.name).join(", ")} already exists there.`, {
          names: taken.map((r) => r.name),
        });
      const reader = new Reader(ctx);
      const wishes: Wish[] = [];
      for (const row of rows)
        wishes.push({
          kind: "write",
          path: body.to.path,
          name: row.name,
          ownerId: null,
          tags: row.tags,
          reminder: row.reminder,
          ...(await reader.content(row)),
        });
      const place = (e: Environment, p: string) => `${e.slug}:${p}`;
      ctx.note({
        target: place(from, body.path),
        to: place(to, body.to.path),
        names: body.names.slice(0, 50),
      });
      // Locked in one order, so two moves in opposite directions cannot wait for each other.
      await ctx.tx
        .select({ id: environments.id })
        .from(environments)
        .where(inArray(environments.id, [from.id, to.id]))
        .orderBy(asc(environments.id))
        .for("update");
      const result = await change(ctx, to, wishes, `Moved from ${place(from, body.path)}`);
      await change(
        ctx,
        from,
        rows.map((r) => ({ kind: "delete", path: body.path, name: r.name, ownerId: null })),
        `Moved to ${place(to, body.to.path)}`,
      );
      return written(result);
    },
    versions: async (ctx, { params, query }) => {
      const environment = await environmentOf(ctx, query.environment);
      const [row] = await secretsIn(ctx, environment, query.path, {
        personal: query.personal,
        name: params.name,
      });
      if (!row || !ctx.project.can("secrets.list", placeOf(row))) throw notFound(params.name);
      if (query.reveal && !ctx.project.can("secrets.read", placeOf(row))) refuse("secrets.read", placeOf(row));
      const rows = await ctx.tx
        .select({ version: secretVersions, actor: commits.actorName })
        .from(secretVersions)
        .innerJoin(commits, eq(commits.id, secretVersions.commitId))
        .where(eq(secretVersions.secretId, row.id))
        .orderBy(desc(secretVersions.version))
        .limit(500);
      const keys = await ctx.project.keys();
      const readable = ctx.project.can("secrets.read", placeOf(row));
      ctx.note({ target: params.name, revealed: query.reveal });
      return {
        items: rows.map(({ version: v, actor }) => {
          const content = readable ? openContent(keys, row, v.version, v.sealed) : null;
          return {
            version: v.version,
            current: v.version === row.version,
            commit: v.commitId,
            actor,
            createdAt: v.createdAt.toISOString(),
            value: query.reveal ? (content?.value ?? null) : null,
            // The list of secrets tells the same about the newest one.
            file: content && fileOf(content),
          };
        }),
      };
    },
    restore: async (ctx, { params, body }) => {
      const environment = await environmentOf(ctx, body.environment);
      await needEach(ctx, "secrets.write", environment, body.path, [params.name], null);
      const [row] = await secretsIn(ctx, environment, body.path, { name: params.name });
      if (!row) throw notFound(params.name);
      const [old] = await ctx.tx
        .select()
        .from(secretVersions)
        .where(and(eq(secretVersions.secretId, row.id), eq(secretVersions.version, body.version)));
      if (!old) throw notFound(`Version ${body.version}`);
      const content = openContent(await ctx.project.keys(), row, old.version, old.sealed);
      ctx.note({ target: params.name, version: body.version });
      return written(
        await change(
          ctx,
          environment,
          [
            {
              kind: "write",
              path: body.path,
              name: row.name,
              ownerId: null,
              comment: "",
              metadata: {},
              ...content,
            },
          ],
          `Restored version ${body.version} of ${row.name}`,
        ),
      );
    },
    search: async (ctx, { body }) => {
      const like = body.name && `%${body.name.replace(/[%_\\]/g, "\\$&")}%`;
      const print =
        body.value === undefined ? undefined : fingerprint((await ctx.project.keys()).fingerprintKey, body.value);
      const rows = await ctx.tx
        .select({ secret: secrets, path: folders.path, environment: environments.slug })
        .from(secrets)
        .innerJoin(folders, eq(folders.id, secrets.folderId))
        .innerJoin(environments, eq(environments.id, secrets.environmentId))
        .innerJoin(
          secretVersions,
          and(eq(secretVersions.secretId, secrets.id), eq(secretVersions.version, secrets.version)),
        )
        .where(
          and(
            eq(secrets.projectId, ctx.project.row.id),
            isNull(secrets.deletedAt),
            isNull(secrets.ownerId),
            like ? sql`${secrets.name} ilike ${like}` : undefined,
            print ? eq(secretVersions.fingerprint, print) : undefined,
          ),
        )
        .orderBy(asc(secrets.name), asc(environments.position))
        .limit(2000);
      // Finding by value tells the value, so it needs the right to read it.
      const action = print ? "secrets.read" : "secrets.list";
      const items = rows
        .filter((r) =>
          ctx.project.can(action, {
            environment: r.environment,
            path: r.path,
            name: r.secret.name,
            tags: r.secret.tags,
          }),
        )
        .slice(0, body.limit)
        .map(({ secret, path, environment }) => ({
          id: secret.id,
          name: secret.name,
          version: secret.version,
          path,
          environment,
          updatedAt: secret.updatedAt.toISOString(),
        }));
      ctx.note({ by: print ? "value" : "name", found: items.length });
      return { items };
    },
    commits: async (ctx, { query }) => {
      const environment = await environmentOf(ctx, query.environment);
      const touching =
        query.path && query.path !== "/"
          ? sql`exists (select from commit_changes c where c.commit_id = ${outer(commits.id)} and (${inJson("before", query.path)} or ${inJson("after", query.path)}))`
          : undefined;
      const rows = await ctx.tx
        .select({
          commit: commits,
          changes: sql<number>`(select count(*)::int from commit_changes c where c.commit_id = ${outer(commits.id)} and ${ownChanges(ctx)})`,
        })
        .from(commits)
        .where(
          and(
            eq(commits.environmentId, environment.id),
            query.after ? lt(commits.number, Number(query.after) || 0) : undefined,
            touching,
          ),
        )
        .orderBy(desc(commits.number))
        .limit(query.limit + 1);
      const items = rows.slice(0, query.limit).map(({ commit, changes }) => ({ ...showCommit(commit), changes }));
      return {
        items: items.filter((i) => i.changes > 0),
        next: rows.length > query.limit ? String(items.at(-1)!.number) : null,
      };
    },
    commit: async (ctx, { params, query }) => {
      const { commit, environment } = await commitOf(ctx, params.commit);
      const rows = await ctx.tx
        .select({ change: commitChanges, secret: secrets, path: folders.path })
        .from(commitChanges)
        .leftJoin(secrets, eq(secrets.id, commitChanges.secretId))
        .leftJoin(folders, eq(folders.id, secrets.folderId))
        .where(and(eq(commitChanges.commitId, commit.id), ownChanges(ctx, commitChanges)));
      const keys = await ctx.project.keys();
      type Row = (typeof rows)[number];
      const contentAt = async (place: Place | null, { secret, path }: Row) => {
        if (!query.reveal || !place || !secret) return null;
        // It may have been closed since. The value from before is often the one of today.
        const now = { environment: environment.slug, path: path!, name: secret.name, tags: secret.tags };
        const then = { ...now, ...place };
        if (![now, then].every((one) => ctx.project.can("secrets.read", one))) return null;
        const [v] = await ctx.tx
          .select()
          .from(secretVersions)
          .where(and(eq(secretVersions.secretId, secret.id), eq(secretVersions.version, place.version)));
        return v ? openContent(keys, secret, v.version, v.sealed) : null;
      };
      const sideOf = (content: Content | null) => ({
        value: content?.value ?? null,
        file: content && fileOf(content),
      });
      const differences = [];
      for (const row of rows) {
        const c = row.change;
        const place = (c.after ?? c.before)!;
        if (!ctx.project.can("secrets.list", { environment: environment.slug, ...place })) continue;
        const [before, after] = [sideOf(await contentAt(c.before, row)), sideOf(await contentAt(c.after, row))];
        differences.push({
          name: place.name,
          path: place.path,
          kind: kindOf(c.before, c.after),
          before: before.value,
          after: after.value,
          files: { before: before.file, after: after.file },
          renamedFrom:
            c.before && c.after && (c.before.name !== c.after.name || c.before.path !== c.after.path)
              ? `${c.before.path === "/" ? "" : c.before.path}/${c.before.name}`
              : null,
        });
      }
      ctx.note({ target: `${environment.slug} #${commit.number}`, revealed: query.reveal });
      return {
        ...showCommit(commit),
        changes: differences.length,
        environment: environment.slug,
        differences,
      };
    },
    rollback: async (ctx, { params, body }) => {
      const { commit, environment } = await commitOf(ctx, params.commit);
      await ctx.tx
        .select({ id: environments.id })
        .from(environments)
        .where(eq(environments.id, environment.id))
        .for("update");
      const inside = (place: Place | null) => !!place && (!body.path || isInside(place.path, body.path));
      const later = await ctx.tx
        .select({ change: commitChanges })
        .from(commitChanges)
        .innerJoin(commits, eq(commits.id, commitChanges.commitId))
        .where(
          and(
            eq(commits.environmentId, environment.id),
            gt(commits.number, commit.number),
            isNull(commitChanges.ownerId),
          ),
        )
        .orderBy(desc(commits.number));
      // Walking back from now: the oldest "before" after that commit is how it was.
      const then = new Map<string, Place | null>();
      for (const { change: c } of later) then.set(c.secretId, c.before);
      const ids = [...then.keys()];
      const now = new Map<string, Place>();
      if (ids.length) {
        const rows = await ctx.tx
          .select({ secret: secrets, path: folders.path })
          .from(secrets)
          .innerJoin(folders, eq(folders.id, secrets.folderId))
          .where(and(inArray(secrets.id, ids), isNull(secrets.deletedAt)));
        for (const { secret, path } of rows)
          now.set(secret.id, {
            folderId: secret.folderId,
            path,
            name: secret.name,
            version: secret.version,
            tags: secret.tags,
          });
      }
      const wishes: Wish[] = [];
      const paths = new Set<string>();
      const changes: { name: string; path: string; kind: "create" | "update" | "delete" }[] = [];
      const same = (a: Place, b: Place) =>
        a.version === b.version && a.name === b.name && a.path === b.path && a.tags.join() === b.tags.join();
      for (const [id, target] of then) {
        const current = now.get(id) ?? null;
        if (
          (!target && !current) ||
          (target && current && same(target, current)) ||
          !(inside(target) || inside(current))
        )
          continue;
        const where = (target ?? current)!;
        for (const place of [target, current]) {
          if (place && !ctx.project.can("secrets.rollback", { environment: environment.slug, ...place }))
            refuse("secrets.rollback", {
              environment: environment.slug,
              path: place.path,
              name: place.name,
            });
        }
        changes.push({ name: where.name, path: where.path, kind: kindOf(current, target) });
        for (const place of [target, current]) if (place) paths.add(place.path);
        wishes.push(
          target
            ? { kind: "put", secretId: id, place: target }
            : { kind: "delete", path: current!.path, name: current!.name, ownerId: null },
        );
      }
      // Places are freed before they are filled again.
      wishes.sort((a, b) => Number(b.kind === "delete") - Number(a.kind === "delete"));
      ctx.note({
        target: `${environment.slug} #${commit.number}`,
        applied: body.apply,
        count: changes.length,
      });
      if (!body.apply || !wishes.length) return { applied: false, commit: null, request: null, changes };
      await needOpenPath(ctx, environment, [...paths]);
      const outcome = await change(ctx, environment, wishes, `Rolled back to #${commit.number}`);
      return { applied: !outcome.requestId, commit: outcome.commitId, request: outcome.requestId, changes };
    },
    tags: async (ctx) => ({
      items: await ctx.tx.select().from(tags).where(eq(tags.projectId, ctx.project.row.id)).orderBy(asc(tags.name)),
    }),
    createTag: async (ctx, { body }) => {
      const [row] = await ctx.tx
        .insert(tags)
        .values({ orgId: ctx.org.id, projectId: ctx.project.row.id, ...body })
        .returning();
      ctx.note({ target: body.name });
      return row!;
    },
    deleteTag: async (ctx, { params }) => {
      const [row] = await ctx.tx
        .delete(tags)
        .where(and(eq(tags.projectId, ctx.project.row.id), sql`${tags.id}::text = ${params.tag}`))
        .returning();
      if (!row) throw notFound("The tag");
      const tagged = and(eq(secrets.projectId, ctx.project.row.id), sql`${secrets.tags} @> array[${row.name}]`);
      const closed = await ctx.tx
        .select({ name: secrets.name, tags: secrets.tags, path: folders.path, environment: environments.slug })
        .from(secrets)
        .innerJoin(folders, eq(folders.id, secrets.folderId))
        .innerJoin(environments, eq(environments.id, secrets.environmentId))
        .where(tagged);
      for (const place of closed)
        needNoGain(ctx, place, { ...place, tags: place.tags.filter((name) => name !== row.name) });
      await ctx.tx
        .update(secrets)
        .set({ tags: sql`array_remove(${secrets.tags}, ${row.name})` })
        .where(tagged);
      ctx.note({ target: row.name });
      return done;
    },
  });

  api.group("rules", contract.rules, {
    list: async (ctx) => ({
      items: await ctx.tx
        .select()
        .from(validationRules)
        .where(eq(validationRules.projectId, ctx.project.row.id))
        .orderBy(asc(validationRules.id)),
    }),
    create: async (ctx, { body }) => {
      for (const source of [body.rule.namePattern, body.rule.valuePattern]) if (source) pattern(source);
      const [row] = await ctx.tx
        .insert(validationRules)
        .values({
          orgId: ctx.org.id,
          projectId: ctx.project.row.id,
          ...body,
          rule: body.rule as never,
        })
        .returning();
      ctx.note({ target: body.name });
      return row!;
    },
    delete: async (ctx, { params }) => {
      const [row] = await ctx.tx
        .delete(validationRules)
        .where(
          and(eq(validationRules.projectId, ctx.project.row.id), sql`${validationRules.id}::text = ${params.rule}`),
        )
        .returning();
      if (!row) throw notFound("The rule");
      ctx.note({ target: row.name });
      return done;
    },
  });

  api.group("folders", contract.folders, {
    list: async (ctx, { query }) => {
      const environment = await environmentOf(ctx, query.environment);
      const rows = await ctx.tx
        .select({ id: folders.id, path: folders.path })
        .from(folders)
        .where(
          and(
            eq(folders.environmentId, environment.id),
            isNull(folders.deletedAt),
            inFolderTree(folders.path, query.path),
          ),
        )
        .orderBy(asc(folders.path));
      return {
        items: rows.filter((f) => ctx.project.can("secrets.list", { environment: environment.slug, path: f.path })),
      };
    },
    create: async (ctx, { body }) => {
      const environment = await environmentOf(ctx, body.environment);
      ctx.project.need("folders.manage", { environment: environment.slug, path: body.path });
      const row = await makeFolder(ctx.tx, environment, body.path);
      ctx.note({ target: `${environment.slug}:${body.path}` });
      return { id: row.id, path: row.path };
    },
    move: async (ctx, { body }) => {
      const environment = await environmentOf(ctx, body.environment);
      if (body.path === "/" || body.to === "/")
        throw new Refusal("invalid_request", "The top folder stays where it is.");
      if (isInside(body.to, body.path)) throw new Refusal("invalid_request", "A folder cannot move into itself.");
      for (const path of [body.path, body.to])
        ctx.project.need("folders.manage", { environment: environment.slug, path });
      const affected = await treeOf(ctx, environment, body.path);
      const moved = (path: string) => body.to + path.slice(body.path.length);
      await needOpenPath(
        ctx,
        environment,
        affected.folders.flatMap((f) => [f.path, moved(f.path)]),
      );
      // Each secret goes away here and comes in there, as when it is moved by itself.
      for (const { place } of affected.secrets) {
        const { path, name, tags } = place;
        const from = { environment: environment.slug, path, name, tags };
        if (!ctx.project.can("secrets.delete", from)) refuse("secrets.delete", from);
        const to = { ...from, path: moved(path) };
        if (!ctx.project.can("secrets.write", to)) refuse("secrets.write", to);
      }
      await needNoGainIn(ctx, environment, affected.folders, (path) => ({
        environment: environment.slug,
        path: moved(path),
      }));
      if (await folderAt(ctx.tx, environment.id, body.to))
        throw new Refusal("already_exists", "There is already a folder with this name.");
      const parent = body.to.slice(0, body.to.lastIndexOf("/")) || "/";
      await makeFolder(ctx.tx, environment, parent);
      for (const f of affected.folders)
        await ctx.tx
          .update(folders)
          .set({ path: moved(f.path) })
          .where(eq(folders.id, f.id));
      await ctx.tx
        .update(imports)
        .set({
          sourcePath: sql`${body.to}::text || substr(${imports.sourcePath}, ${body.path.length + 1})`,
        })
        .where(and(eq(imports.sourceEnvironmentId, environment.id), inFolderTree(imports.sourcePath, body.path)));
      await moveMakers(ctx.tx, environment.id, body.path, body.to);
      await folderCommit(
        ctx,
        environment,
        affected.secrets,
        (place) => ({ ...place, path: moved(place.path) }),
        `Moved ${body.path} to ${body.to}`,
      );
      ctx.note({ target: `${environment.slug}:${body.path}`, to: body.to });
      return done;
    },
    delete: async (ctx, { body }) => {
      const environment = await environmentOf(ctx, body.environment);
      if (body.path === "/") throw new Refusal("invalid_request", "The top folder stays.");
      ctx.project.need("folders.manage", { environment: environment.slug, path: body.path });
      await needFolder(ctx.tx, environment.id, body.path);
      const affected = await treeOf(ctx, environment, body.path);
      await needOpenPath(
        ctx,
        environment,
        affected.folders.map((f) => f.path),
      );
      for (const s of affected.secrets) {
        if (!ctx.project.can("secrets.delete", { environment: environment.slug, ...s.place }))
          refuse("secrets.delete", {
            environment: environment.slug,
            path: s.place.path,
            name: s.place.name,
          });
        if (s.managedBy) throw new Refusal("protected", byWhom(s.place.name, s.managedBy));
      }
      const makers = await makersIn(ctx.tx, environment.id, body.path);
      if (makers.length)
        throw new Refusal("in_use", `Something in this folder still makes credentials: ${makers.join(", ")}.`, {
          makers,
        });
      await folderCommit(ctx, environment, affected.secrets, () => null, `Deleted ${body.path}`);
      const ids = affected.folders.map((f) => f.id);
      await ctx.tx
        .update(secrets)
        .set({ deletedAt: new Date() })
        .where(and(inArray(secrets.folderId, ids), isNull(secrets.deletedAt)));
      await ctx.tx
        .delete(imports)
        .where(
          or(
            inArray(imports.folderId, ids),
            and(eq(imports.sourceEnvironmentId, environment.id), inFolderTree(imports.sourcePath, body.path)),
          ),
        );
      await ctx.tx.update(folders).set({ deletedAt: new Date() }).where(inArray(folders.id, ids));
      ctx.note({ target: `${environment.slug}:${body.path}`, secrets: affected.secrets.length });
      return done;
    },
    compare: async (ctx, { query }) => {
      const list = await ctx.tx
        .select()
        .from(environments)
        .where(eq(environments.projectId, ctx.project.row.id))
        .orderBy(asc(environments.position));
      const byName = new Map<string, Map<string, { print: string; imported: boolean; readable: boolean }>>();
      const reader = new Reader(ctx);
      const empty = fingerprint((await ctx.project.keys()).fingerprintKey, "").toString("hex");
      for (const environment of list) {
        for (const row of visible(ctx, [...(await reader.folder(environment, query.path)).values()])) {
          const cells = byName.get(row.name) ?? new Map();
          cells.set(environment.slug, {
            print: row.print.toString("hex"),
            imported: row.from !== null,
            readable: ctx.project.can("secrets.read", placeOf(row)),
          });
          byName.set(row.name, cells);
        }
      }
      const needle = query.search?.toLowerCase();
      const all = [...byName]
        .filter(([name]) => !needle || name.toLowerCase().includes(needle))
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([name, cells]) => {
          const groups = [...new Set([...cells.values()].filter((c) => c.readable).map((c) => c.print))];
          return {
            name,
            different: cells.size < list.length || groups.length > 1,
            environments: list.map((e) => {
              const cell = cells.get(e.slug);
              const state = !cell
                ? ("missing" as const)
                : cell.readable && cell.print === empty
                  ? ("empty" as const)
                  : cell.imported
                    ? ("imported" as const)
                    : ("set" as const);
              // Whether two values are equal is only told to somebody who may read both.
              return {
                environment: e.slug,
                state,
                group: cell?.readable ? groups.indexOf(cell.print) + 1 : null,
              };
            }),
          };
        })
        .filter((r) => !query.different || r.different);
      const start = query.after ? all.findIndex((r) => r.name > query.after!) : 0;
      const items = start < 0 ? [] : all.slice(start, start + query.limit);
      return {
        items,
        total: all.length,
        next: start >= 0 && start + query.limit < all.length ? items.at(-1)!.name : null,
      };
    },
    replicate: async (ctx, { body }) => {
      const from = await environmentOf(ctx, body.from);
      const reader = new Reader(ctx);
      const source = await secretsIn(ctx, from, body.path, { recursive: true });
      for (const row of source)
        if (!ctx.project.can("secrets.read", placeOf(row))) refuse("secrets.read", placeOf(row));
      const changes: {
        environment: string;
        name: string;
        path: string;
        kind: "create" | "update";
      }[] = [];
      const plans: { environment: Environment; wishes: Wish[] }[] = [];
      for (const slug of [...new Set(body.to)].sort()) {
        const environment = await environmentOf(ctx, slug);
        if (environment.id === from.id)
          throw new Refusal("invalid_request", "A folder is not copied to its own environment.");
        const there = new Map(
          (await secretsIn(ctx, environment, body.path, { recursive: true })).map((r) => [`${r.path}\n${r.name}`, r]),
        );
        const wishes: Wish[] = [];
        for (const row of source) {
          const other = there.get(`${row.path}\n${row.name}`);
          // That two values are equal is only told to somebody who may read both.
          const same = other?.print.equals(row.print) && ctx.project.can("secrets.read", placeOf(other));
          if (other && (!body.overwrite || same)) continue;
          if (
            !ctx.project.can("secrets.write", {
              environment: slug,
              path: row.path,
              name: row.name,
              tags: other?.tags ?? row.tags,
            })
          )
            refuse("secrets.write", { environment: slug, path: row.path, name: row.name });
          wishes.push({
            kind: "write",
            path: row.path,
            name: row.name,
            ownerId: null,
            tags: row.tags,
            expected: other?.version ?? 0,
            ...(await reader.content(row)),
          });
          changes.push({
            environment: slug,
            name: row.name,
            path: row.path,
            kind: other ? "update" : "create",
          });
        }
        if (wishes.length) plans.push({ environment, wishes });
      }
      const waiting: string[] = [];
      if (body.apply)
        for (const plan of plans) {
          const { requestId } = await change(
            ctx,
            plan.environment,
            plan.wishes,
            `Copied from ${from.slug}:${body.path}`,
          );
          if (requestId) waiting.push(requestId);
        }
      ctx.note({
        target: `${from.slug}:${body.path}`,
        to: body.to,
        applied: body.apply,
        count: changes.length,
      });
      return { applied: body.apply && waiting.length < plans.length, requests: waiting, changes };
    },
    imports: async (ctx, { query }) => {
      const environment = await environmentOf(ctx, query.environment);
      const folder = await needFolder(ctx.tx, environment.id, query.path);
      return {
        items: await ctx.tx
          .select({
            id: imports.id,
            environment: environments.slug,
            path: imports.sourcePath,
            position: imports.position,
          })
          .from(imports)
          .innerJoin(environments, eq(environments.id, imports.sourceEnvironmentId))
          .where(eq(imports.folderId, folder.id))
          .orderBy(asc(imports.position)),
      };
    },
    setImports: async (ctx, { body }) => {
      const environment = await environmentOf(ctx, body.environment);
      ctx.project.need("imports.manage", { environment: environment.slug, path: body.path });
      await needOpenPath(ctx, environment, [body.path]);
      const folder = await needFolder(ctx.tx, environment.id, body.path);
      const rows = [];
      for (const [position, item] of body.imports.entries()) {
        const source = await environmentOf(ctx, item.environment);
        if (source.id === environment.id && item.path === body.path)
          throw new Refusal("invalid_request", "A folder cannot import itself.");
        ctx.project.need("secrets.read", { environment: source.slug, path: item.path });
        rows.push({
          orgId: ctx.org.id,
          projectId: ctx.project.row.id,
          environmentId: environment.id,
          folderId: folder.id,
          sourceEnvironmentId: source.id,
          sourcePath: item.path,
          position,
        });
      }
      await ctx.tx.delete(imports).where(eq(imports.folderId, folder.id));
      if (rows.length) await ctx.tx.insert(imports).values(rows);
      await wakeSyncs(ctx, environment);
      ctx.note({ target: `${environment.slug}:${body.path}`, imports: body.imports });
      return done;
    },
  });
}

const kindOf = (before: unknown, after: unknown) =>
  !before ? ("create" as const) : !after ? ("delete" as const) : ("update" as const);
const showCommit = (row: typeof commits.$inferSelect) => ({
  id: row.id,
  number: row.number,
  message: row.message,
  actor: { kind: row.actorKind, name: row.actorName },
  createdAt: row.createdAt.toISOString(),
});
const inJson = (side: "before" | "after", path: string) =>
  sql`(c.${sql.raw(side)}->>'path' = ${path} or starts_with(c.${sql.raw(side)}->>'path', ${`${path}/`}))`;
/** A change to somebody else's personal value is not shown, not even its name. */
function ownChanges(ctx: Context, table?: typeof commitChanges) {
  const me = mine(ctx);
  const owner = table ? sql`${table.ownerId}` : sql`c.owner_id`;
  return me ? sql`(${owner} is null or ${owner} = ${me})` : sql`${owner} is null`;
}
async function commitOf(ctx: Context, id: string) {
  const [row] = await ctx.tx
    .select({ commit: commits, environment: environments })
    .from(commits)
    .innerJoin(environments, eq(environments.id, commits.environmentId))
    .where(and(eq(commits.projectId, ctx.project.row.id), sql`${commits.id}::text = ${id}`));
  if (!row) throw notFound("The commit");
  return row;
}
async function knownTags(ctx: Context, names: string[]) {
  const wanted = [...new Set(names)];
  if (!wanted.length) return;
  const rows = await ctx.tx
    .select({ name: tags.name })
    .from(tags)
    .where(and(eq(tags.projectId, ctx.project.row.id), inArray(tags.name, wanted)));
  const missing = wanted.filter((n) => !rows.some((r) => r.name === n));
  if (missing.length) throw new Refusal("not_found", `There is no tag called ${missing.join(", ")}.`, { missing });
}
type Affected = { id: string; ownerId: string | null; managedBy: string | null; place: Place };
async function treeOf(ctx: Context, environment: Environment, path: string) {
  await ctx.tx
    .select({ id: environments.id })
    .from(environments)
    .where(eq(environments.id, environment.id))
    .for("update");
  const list = await ctx.tx
    .select()
    .from(folders)
    .where(and(eq(folders.environmentId, environment.id), isNull(folders.deletedAt), inFolderTree(folders.path, path)));
  if (!list.length) throw notFound(`The folder ${path}`);
  const rows = await ctx.tx
    .select({ secret: secrets, path: folders.path })
    .from(secrets)
    .innerJoin(folders, eq(folders.id, secrets.folderId))
    .where(
      and(
        inArray(
          secrets.folderId,
          list.map((f) => f.id),
        ),
        isNull(secrets.deletedAt),
      ),
    );
  return {
    folders: list,
    secrets: rows.map(
      ({ secret: s, path: p }): Affected => ({
        id: s.id,
        ownerId: s.ownerId,
        managedBy: s.managedBy,
        place: { folderId: s.folderId, path: p, name: s.name, version: s.version, tags: s.tags },
      }),
    ),
  };
}
async function folderCommit(
  ctx: Context,
  environment: Environment,
  affected: Affected[],
  after: (place: Place) => Place | null,
  message: string,
) {
  if (!affected.length) return;
  const commitId = Bun.randomUUIDv7();
  await writeCommit(ctx, environment, commitId, message);
  await ctx.tx.insert(commitChanges).values(
    affected.map((s) => ({
      orgId: ctx.org.id,
      commitId,
      secretId: s.id,
      ownerId: s.ownerId,
      before: s.place,
      after: after(s.place),
    })),
  );
}
