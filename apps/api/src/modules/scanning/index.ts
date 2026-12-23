import { type AnswerInput, contract, type RepositoryKind, repositoryKinds } from "@hirz/contracts";
import { hashToken, newToken } from "@hirz/crypto";
import { connections, environments, folders, leaks, repositories, rotations, secrets, secretVersions } from "@hirz/db";
import { lineAt, type RepositoryThere } from "@hirz/providers";
import { and, count, desc, eq, inArray, isNull, lt, or, type SQL, sql } from "drizzle-orm";
import type { Context } from "../../core/context";
import { done, notFound, Refusal } from "../../core/errors";
import { limit } from "../../core/limits";
import type { Api } from "../../core/server";
import { type ConnectionRow, connectionFor, patient, serviceOf, toRefusal } from "../connections";
import { isChanged, type RepositoryRow } from "./read";

type ShownLeak = AnswerInput<typeof contract.leaks.get>;
type ShownRepository = AnswerInput<typeof contract.repositories.look>;
const isRepositoryKind = (kind: string): kind is RepositoryKind =>
  (repositoryKinds as readonly string[]).includes(kind);

export function scanningModule(api: Api) {
  const { services } = api;

  const show = async (ctx: Context, only?: SQL): Promise<ShownRepository[]> => {
    const rows = await ctx.tx
      .select({
        row: repositories,
        connection: { id: connections.id, kind: connections.kind, name: connections.name },
        open: sql<number>`(select count(*)::int from leaks where leaks.repository_id = repositories.id and leaks.state = 'open' and not ${isChanged})`,
        reading: sql<boolean>`coalesce(${repositories.busyUntil} > now(), false)`,
      })
      .from(repositories)
      .innerJoin(connections, eq(connections.id, repositories.connectionId))
      .where(and(eq(repositories.projectId, ctx.project.row.id), only))
      .orderBy(repositories.name);
    return rows.map(({ row, connection, open, reading }) => ({
      ...{ id: row.id, name: row.name, url: row.url, told: row.told, commits: row.commits, partial: row.partial, open },
      connection: { ...connection, kind: connection.kind as RepositoryKind },
      state: row.failures ? "failing" : reading ? "reading" : row.lastLookAt ? "watched" : "new",
      lastLookAt: row.lastLookAt?.toISOString() ?? null,
      problem: row.problem,
      createdAt: row.createdAt.toISOString(),
    }));
  };
  const repositoryOf = async (ctx: Context, id: string): Promise<RepositoryRow> => {
    const [row] = await ctx.tx
      .select()
      .from(repositories)
      .where(
        and(
          eq(repositories.projectId, ctx.project.row.id),
          sql`(${repositories.id}::text = ${id} or ${repositories.name} = ${id})`,
        ),
      )
      .for("update");
    if (!row) throw notFound("The repository");
    return row;
  };
  const from = async (ctx: Context, id: string) => {
    const connection = await connectionFor(ctx, id);
    if (!isRepositoryKind(connection.kind))
      throw new Refusal("invalid_request", "This connection has no repositories.", {
        problems: [{ field: "connection", problem: `Choose one of: ${repositoryKinds.join(", ")}.` }],
      });
    return { connection, there: (await serviceOf(services, ctx.tx, connection)).repositories! };
  };
  const start = (ctx: Context, id: string) => services.jobs.send(ctx.tx, "repositories.read", { id });

  api.group("repositories", contract.repositories, {
    list: async (ctx) => ({ items: await show(ctx) }),
    choices: async (ctx, { query }) => {
      const { connection, there } = await from(ctx, query.connection);
      const all = await there.list().catch(toRefusal);
      const rows = await ctx.tx
        .select({ id: repositories.externalId })
        .from(repositories)
        .where(and(eq(repositories.projectId, ctx.project.row.id), eq(repositories.connectionId, connection.id)));
      const watched = new Set(rows.map(({ id }) => id));
      return { items: all.map(({ id, name, url }) => ({ name, url, watched: watched.has(id) })) };
    },
    add: async (ctx, { body }) => {
      await patient(ctx.tx);
      const { connection, there } = await from(ctx, body.connection);
      const names = [...new Set(body.repositories)];
      const found: RepositoryThere[] = [];
      for (let i = 0; i < names.length; i += 8)
        found.push(...(await Promise.all(names.slice(i, i + 8).map((name) => there.named(name).catch(toRefusal)))));
      const rows = await ctx.tx
        .insert(repositories)
        .values(
          found.map(({ id, name, url }) => ({
            ...{ orgId: ctx.org.id, projectId: ctx.project.row.id, connectionId: connection.id },
            ...{ externalId: id, name, url, nextLookAt: sql`now()` },
          })),
        )
        .onConflictDoNothing()
        .returning({ id: repositories.id, name: repositories.name });
      if (!rows.length) throw new Refusal("already_exists", "They are read already.");
      ctx.note({ target: rows.map(({ name }) => name).join(", "), connection: connection.name });
      for (const { id } of rows) await start(ctx, id);
      // It needs a right that not every credential has, and it works without it. So nobody waits for it.
      ctx.after(() =>
        tellUs(
          connection,
          rows.map(({ id }) => id),
        ),
      );
      return {
        items: await show(
          ctx,
          inArray(
            repositories.id,
            rows.map(({ id }) => id),
          ),
        ),
      };
    },
    look: async (ctx, { params }) => {
      const row = await repositoryOf(ctx, params.repository);
      ctx.note({ target: row.name });
      await ctx.tx.update(repositories).set({ nextLookAt: sql`now()` }).where(eq(repositories.id, row.id));
      await start(ctx, row.id);
      if (!row.hookId) {
        const connection = await connectionFor(ctx, row.connectionId);
        ctx.after(() => tellUs(connection, [row.id]));
      }
      return (await show(ctx, eq(repositories.id, row.id)))[0]!;
    },
    remove: async (ctx, { params }) => {
      const row = await repositoryOf(ctx, params.repository);
      await ctx.tx.delete(repositories).where(eq(repositories.id, row.id));
      ctx.note({ target: row.name });
      const { hookId } = row;
      if (hookId) {
        const { there } = await from(ctx, row.connectionId);
        // One that is left behind calls an address that nobody answers, and the service gives it up.
        ctx.after(() => there.untell(asThere(row), hookId).then(nothing, nothing));
      }
      return done;
    },
  });
  const nothing = () => undefined;
  const asThere = ({ externalId, name, url }: RepositoryRow): RepositoryThere => ({ id: externalId, name, url });

  /** Asks the service to call us after every push. Until it does, it is asked every 30 seconds. */
  async function tellUs(connection: ConnectionRow, ids: string[]) {
    // Nobody calls an address without a certificate, and none on this machine.
    if (!services.settings.HIRZ_URL.startsWith("https://")) return;
    const { system } = services;
    const { repositories: there } = await serviceOf(services, system, connection);
    for (const id of ids) {
      const token = newToken("x").slice(2);
      const [row] = await system
        .update(repositories)
        .set({ hookHash: hashToken(token) })
        .where(and(eq(repositories.id, id), isNull(repositories.hookId)))
        .returning();
      if (!row) continue;
      try {
        const hookId = await there!.tell(asThere(row), `${services.settings.HIRZ_URL}/v1/pushed/${token}`);
        await system.update(repositories).set({ hookId }).where(eq(repositories.id, id));
      } catch {
        await system.update(repositories).set({ hookHash: null }).where(eq(repositories.id, id));
      }
    }
  }
  /**
   * What the service calls after a push. The address is the secret, and all
   * that a call can do is that we look a little sooner: what was pushed is
   * read from the service itself.
   */
  api.http.post("/v1/pushed/:token", async (c) => {
    const [row] = await services.system
      .update(repositories)
      .set({ hookHeardAt: sql`now()`, told: true, nextLookAt: sql`now()` })
      .where(eq(repositories.hookHash, hashToken(c.req.param("token"))))
      .returning({ id: repositories.id });
    if (!row) return c.notFound();
    await limit(services.system, `pushed/${row.id}`, 120, 60);
    const said: any = await c.req.json().catch(() => null);
    const pushed = [said?.after, ...(said?.push?.changes ?? []).map((change: any) => change?.new?.target?.hash)]
      .filter((hash) => /^(?!0{40})[0-9a-f]{40}$/.test(String(hash)))
      .slice(0, 20);
    await services.jobs.send(services.system, "repositories.read", { id: row.id, pushed });
    return c.json({ ok: true }, 202);
  });

  /**
   * The secrets that have these values, for those who may read them anyway.
   * Anybody else could push guesses and see here which one is right.
   */
  const secretsOf = async (ctx: Context, ids: string[]) => {
    const rows = ids.length
      ? await ctx.tx
          .select({
            leak: leaks.id,
            secret: { id: secrets.id, name: secrets.name, environment: environments.slug, path: folders.path },
            tags: secrets.tags,
            rotation: {
              id: rotations.id,
              name: rotations.name,
              state: rotations.state,
              oldEndsAt: rotations.oldEndsAt,
            },
          })
          .from(leaks)
          .innerJoin(
            secretVersions,
            and(
              eq(secretVersions.projectId, leaks.projectId),
              or(eq(secretVersions.fingerprint, leaks.mark), eq(secretVersions.fingerprint, leaks.markOfFile)),
            ),
          )
          .innerJoin(secrets, and(eq(secrets.id, secretVersions.secretId), isNull(secrets.deletedAt)))
          .innerJoin(environments, eq(environments.id, secrets.environmentId))
          .innerJoin(folders, eq(folders.id, secrets.folderId))
          .leftJoin(rotations, sql`${secrets.managedBy} = 'rotation:' || ${rotations.id}::text`)
          .where(and(inArray(leaks.id, ids), or(isNull(secrets.ownerId), eq(secrets.ownerId, ctx.actor.id))))
          // The one that has the value now comes first.
          .orderBy(sql`(${secrets.version} = ${secretVersions.version}) desc`, secrets.createdAt)
      : [];
    const found = new Map<string, NonNullable<ShownLeak["secret"]>>();
    for (const { leak, secret, tags, rotation } of rows)
      if (!found.has(leak) && ctx.project.can("secrets.read", { ...secret, tags }))
        found.set(leak, {
          ...secret,
          rotation: rotation && { ...rotation, oldEndsAt: rotation.oldEndsAt?.toISOString() ?? null },
        });
    return found;
  };
  const read = async (ctx: Context, only: SQL | undefined, most = 1): Promise<ShownLeak[]> => {
    const rows = await ctx.tx
      .select({ row: leaks, repository: repositories, kind: connections.kind, changed: isChanged })
      .from(leaks)
      .innerJoin(repositories, eq(repositories.id, leaks.repositoryId))
      .innerJoin(connections, eq(connections.id, repositories.connectionId))
      .where(and(eq(leaks.projectId, ctx.project.row.id), only))
      .orderBy(desc(leaks.id))
      .limit(most);
    const found = await secretsOf(
      ctx,
      rows.map(({ row }) => row.id),
    );
    return rows.map(({ row, repository, kind, changed }) => {
      const over = row.state === "open" && changed;
      return {
        ...{
          id: row.id,
          rule: row.rule,
          title: row.title,
          name: row.name,
          shown: row.shown,
          path: row.path,
          line: row.line,
        },
        ...{ commit: row.commit, author: row.author, link: lineAt(kind, repository.url, row) },
        repository: { id: repository.id, name: repository.name },
        committedAt: row.committedAt.toISOString(),
        foundAt: row.foundAt.toISOString(),
        state: over ? "changed" : row.state,
        closed: over
          ? { at: new Date().toISOString(), by: "Leak scan", note: null }
          : row.closedAt && { at: row.closedAt.toISOString(), by: row.closedBy ?? "", note: row.note },
        secret: found.get(row.id) ?? null,
      };
    });
  };
  const leakOf = async (ctx: Context, id: string) => {
    const [shown] = await read(ctx, sql`${leaks.id}::text = ${id}`);
    if (!shown) throw notFound("The leaked secret");
    return shown;
  };
  const stateIs = (state: "open" | "changed" | "fine") =>
    state === "fine"
      ? eq(leaks.state, "fine")
      : state === "open"
        ? and(eq(leaks.state, "open"), sql`not ${isChanged}`)
        : or(eq(leaks.state, "changed"), and(eq(leaks.state, "open"), isChanged));

  api.group("leaks", contract.leaks, {
    list: async (ctx, { query: { limit: most, after, state, repository, search } }) => {
      const like = search && `%${search.replace(/[\\%_]/g, "\\$&")}%`;
      const only = and(
        repository ? eq(leaks.repositoryId, repository) : undefined,
        like
          ? sql`(${leaks.path} ilike ${like} or ${leaks.name} ilike ${like} or ${leaks.author} ilike ${like} or ${leaks.title} ilike ${like})`
          : undefined,
      );
      const [counts] = await ctx.tx
        .select({
          open: sql<number>`count(*) filter (where ${stateIs("open")})::int`,
          changed: sql<number>`count(*) filter (where ${stateIs("changed")})::int`,
          fine: sql<number>`count(*) filter (where ${stateIs("fine")})::int`,
        })
        .from(leaks)
        .where(and(eq(leaks.projectId, ctx.project.row.id), only));
      const items = await read(
        ctx,
        and(only, state === "all" ? undefined : stateIs(state), after ? lt(leaks.id, after) : undefined),
        most + 1,
      );
      return { items: items.slice(0, most), next: items.length > most ? items[most - 1]!.id : null, counts: counts! };
    },
    get: async (ctx, { params }) => leakOf(ctx, params.leak),
    close: async (ctx, { params, body: { as, note } }) => {
      const leak = await leakOf(ctx, params.leak);
      if (leak.state !== "open") throw new Refusal("conflict", "Somebody has dealt with it already.");
      const [still] = await ctx.tx
        .select({ count: count() })
        .from(leaks)
        .innerJoin(
          secretVersions,
          sql`${secretVersions.projectId} = ${leaks.projectId} and ${secretVersions.fingerprint} in (${leaks.mark}, ${leaks.markOfFile})`,
        )
        .innerJoin(secrets, and(eq(secrets.id, secretVersions.secretId), eq(secrets.version, secretVersions.version)))
        .where(and(eq(leaks.id, leak.id), isNull(secrets.deletedAt)));
      if (as === "changed" && still?.count && leak.secret)
        throw new Refusal("conflict", `${leak.secret.name} still has the leaked value. Change it first.`);
      await ctx.tx
        .update(leaks)
        .set({ state: as, note: note || null, closedBy: ctx.actor.name, closedAt: new Date() })
        .where(eq(leaks.id, leak.id));
      const { title, path, repository } = leak;
      ctx.note({ target: `${repository.name}/${path}`, as, note });
      ctx.emit("leak.closed", { id: leak.id, name: repository.name, title, path, as });
      return leakOf(ctx, leak.id);
    },
    reopen: async (ctx, { params }) => {
      const leak = await leakOf(ctx, params.leak);
      if (leak.state === "open") throw new Refusal("conflict", "It is open already.");
      await ctx.tx
        .update(leaks)
        .set({ state: "open", note: null, closedBy: null, closedAt: null })
        .where(eq(leaks.id, leak.id));
      ctx.note({ target: `${leak.repository.name}/${leak.path}` });
      return leakOf(ctx, leak.id);
    },
  });
}
