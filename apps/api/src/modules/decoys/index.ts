import { type AnswerInput, contract, type DecoyKind, decoyKinds } from "@hirz/contracts";
import { hashToken, newToken } from "@hirz/crypto";
import { connections, decoys, decoyUses, environments, isDuplicate, secrets } from "@hirz/db";
import { newName, ProviderError } from "@hirz/providers";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { refuse } from "../../core/access";
import type { Context } from "../../core/context";
import { done, notFound, Refusal } from "../../core/errors";
import { readSettingsOf } from "../../core/hidden";
import { limit } from "../../core/limits";
import type { Api } from "../../core/server";
import { connectionFor, patient, toRefusal } from "../connections";
import { change, needOpenPath } from "../secrets/change";
import { environmentOf, needFolder } from "../secrets/places";
import { type DecoyRow, planted, sideOf, tried } from "./engine";

type Found = { row: DecoyRow; environment: string; connection: { id: string; name: string } };

/** What the real service says to a key that it does not know. */
const refusals: Record<DecoyKind, () => Response> = {
  openai: () =>
    Response.json(
      {
        error: {
          message: "Incorrect API key provided.",
          type: "invalid_request_error",
          param: null,
          code: "invalid_api_key",
        },
      },
      { status: 401 },
    ),
  "aws-iam": () =>
    new Response(
      `<ErrorResponse><Error><Type>Sender</Type><Code>InvalidClientTokenId</Code><Message>The security token included in the request is invalid.</Message></Error><RequestId>${crypto.randomUUID()}</RequestId></ErrorResponse>`,
      { status: 403, headers: { "content-type": "text/xml" } },
    ),
};

export function decoysModule(api: Api) {
  const { services } = api;
  const find = (ctx: Context, id?: string): Promise<Found[]> =>
    ctx.tx
      .select({
        row: decoys,
        environment: environments.slug,
        connection: { id: connections.id, name: connections.name },
      })
      .from(decoys)
      .innerJoin(environments, eq(environments.id, decoys.environmentId))
      .innerJoin(connections, eq(connections.id, decoys.connectionId))
      .where(
        and(eq(decoys.projectId, ctx.project.row.id), id === undefined ? undefined : sql`${decoys.id}::text = ${id}`),
      )
      .orderBy(asc(decoys.name));
  const show = async (ctx: Context, all: Found[]): Promise<AnswerInput<typeof contract.decoys.create>[]> => {
    if (!all.length) return [];
    const uses = await ctx.tx
      .select({
        id: decoyUses.decoyId,
        count: sql<number>`count(*)::int`,
        last: sql<string>`to_json(max(${decoyUses.at}))#>>'{}'`,
      })
      .from(decoyUses)
      .where(
        inArray(
          decoyUses.decoyId,
          all.map(({ row }) => row.id),
        ),
      )
      .groupBy(decoyUses.decoyId);
    return all.map(({ row, environment, connection }) => {
      const used = uses.find(({ id }) => id === row.id);
      return {
        id: row.id,
        name: row.name,
        kind: row.kind as DecoyKind,
        connection,
        environment,
        path: row.path,
        settings: row.settings,
        names: Object.values(row.names),
        uses: used?.count ?? 0,
        lastUse: used ? new Date(used.last).toISOString() : null,
        checkedAt: row.checkedAt?.toISOString() ?? null,
        problem: row.problem,
        createdAt: row.createdAt.toISOString(),
      };
    });
  };
  const one = async (ctx: Context, id: string) => {
    const [found] = await find(ctx, id);
    if (!found) throw notFound("The decoy");
    const place = { environment: found.environment, path: found.row.path };
    if (!ctx.project.can("decoys.manage", place)) refuse("decoys.manage", place);
    return found;
  };

  api.group("decoys", contract.decoys, {
    list: async (ctx) => {
      const all = await find(ctx);
      const mine = all.filter(({ row, environment }) =>
        ctx.project.can("decoys.manage", { environment, path: row.path }),
      );
      return { items: await show(ctx, mine) };
    },
    create: async (ctx, { body }) => {
      const { name, kind, environment: slug, path } = body;
      const facts = decoyKinds[kind];
      const environment = await environmentOf(ctx, slug);
      ctx.project.need("decoys.manage", { environment: slug, path });
      ctx.project.need("secrets.write", { environment: slug, path });
      await needOpenPath(ctx, environment, [path]);
      const folder = await needFolder(ctx.tx, environment.id, path);
      const connection = await connectionFor(ctx, body.connection);
      if (!(facts.connection as readonly string[]).includes(connection.kind))
        throw new Refusal("invalid_request", `${facts.title} needs another connection.`, {
          problems: [{ field: "body.connection", problem: `Choose one of: ${facts.connection.join(", ")}.` }],
        });
      const settings = readSettingsOf(facts.settings, body.settings) as {
        trap: boolean;
        user?: string;
        project?: string;
      };
      const names: Record<string, string> = { ...facts.fields, ...(settings.trap && { trap: facts.trap }) };
      const taken = await ctx.tx
        .select({ name: secrets.name })
        .from(secrets)
        .where(
          and(eq(secrets.folderId, folder.id), inArray(secrets.name, Object.values(names)), isNull(secrets.deletedAt)),
        );
      if (taken.length)
        throw new Refusal(
          "already_exists",
          `${taken[0]!.name} is in this folder already. A decoy belongs where no program reads its secrets.`,
          { name: taken[0]!.name },
        );
      const [same] = await ctx.tx
        .select({ id: decoys.id })
        .from(decoys)
        .where(and(eq(decoys.projectId, ctx.project.row.id), eq(decoys.name, name)));
      if (same) throw new Refusal("already_exists", "There is a decoy with this name.");

      const id = Bun.randomUUIDv7();
      const token = newToken("x").slice(2);
      // Nobody else has this name, so what is found under it later is ours.
      const real = `${settings.user ?? settings.project}-${newName({ length: 11 }).slice(5)}`;
      await patient(ctx.tx);
      const side = await sideOf(services, ctx.tx, { connectionId: connection.id, kind, settings }).catch(toRefusal);
      const made = await side.make(real).catch(async (error) => {
        // Half of it may be there. Without it somebody would wonder one day whose it is.
        if (!(error instanceof ProviderError && error.code === "EntityAlreadyExists"))
          await side.remove(kind === "openai" ? { name: real } : { user: real }).catch(() => undefined);
        return toRefusal(error);
      });
      try {
        const address = `${services.settings.HIRZ_URL}/v1/trap/${token}${kind === "openai" ? "/v1" : ""}`;
        const values: Record<string, string> = { ...made.fields, ...(settings.trap && { trap: address }) };
        const wishes = Object.entries(names).map(([part, secret]) => ({
          kind: "write" as const,
          path,
          name: secret,
          ownerId: null,
          value: values[part]!,
        }));
        const { written } = await change(ctx, environment, wishes, `Added ${Object.values(names).join(", ")}`);
        await ctx.tx
          .update(secrets)
          .set({ managedBy: planted(id) })
          .where(
            inArray(
              secrets.id,
              written.map(({ secretId }) => secretId),
            ),
          );
        await ctx.tx.insert(decoys).values({
          id,
          orgId: ctx.org.id,
          projectId: ctx.project.row.id,
          environmentId: environment.id,
          path,
          connectionId: connection.id,
          kind,
          name,
          settings,
          names,
          handle: made.handle,
          hash: hashToken(token),
        });
      } catch (error) {
        await side.remove(made.handle).catch(() => undefined);
        if (isDuplicate(error)) throw new Refusal("already_exists", "There is a decoy with this name.");
        throw error;
      }
      ctx.note({ target: name, kind, environment: slug, path, connection: connection.name });
      return (await show(ctx, await find(ctx, id)))[0]!;
    },
    uses: async (ctx, { params, query }) => {
      const { row } = await one(ctx, params.decoy);
      const items = await ctx.tx
        .select()
        .from(decoyUses)
        .where(
          and(eq(decoyUses.decoyId, row.id), query.after ? sql`${decoyUses.id}::text < ${query.after}` : undefined),
        )
        .orderBy(desc(decoyUses.id))
        .limit(query.limit + 1);
      const page = items.slice(0, query.limit);
      return {
        items: page.map(({ id, at, address, client, what }) => ({ id, at: at.toISOString(), address, client, what })),
        next: items.length > query.limit ? page.at(-1)!.id : null,
      };
    },
    delete: async (ctx, { params }) => {
      const { row, environment: slug } = await one(ctx, params.decoy);
      await patient(ctx.tx);
      const side = await sideOf(services, ctx.tx, row).catch(toRefusal);
      await side.remove(row.handle).catch(toRefusal);
      const environment = await environmentOf(ctx, slug);
      const mine = await ctx.tx
        .update(secrets)
        .set({ managedBy: null })
        .where(eq(secrets.managedBy, planted(row.id)))
        .returning({ name: secrets.name, deletedAt: secrets.deletedAt });
      const wishes = mine
        .filter(({ deletedAt }) => !deletedAt)
        .map(({ name }) => ({ kind: "delete" as const, path: row.path, name, ownerId: null }));
      if (wishes.length) await change(ctx, environment, wishes, `Deleted ${wishes.map(({ name }) => name).join(", ")}`);
      await ctx.tx.delete(decoys).where(eq(decoys.id, row.id));
      ctx.note({ target: row.name });
      return done;
    },
  });

  // The address that is planted beside a key. Nothing that is sent here is kept, only who sent it and when.
  api.http.all("/v1/trap/:token/*", async (c) => {
    const { ip } = c.get("info");
    const [row] = await services.system
      .select()
      .from(decoys)
      .where(eq(decoys.hash, hashToken(c.req.param("token"))));
    if (!row) return c.notFound();
    const at = new Date();
    const path = c.req.path.split("/").slice(4).join("/");
    const use = {
      id: crypto.randomUUID(),
      at,
      address: ip,
      client: c.req.header("user-agent") ?? null,
      what: `${c.req.method} /${path}`,
    };
    // The first ones tell everything. A flood is not written down to its end.
    const few = await limit(services.system, `trap/${row.id}/${ip}`, 100, 3600).then(
      () => true,
      () => false,
    );
    if (few) await tried(services, row, [use]);
    return refusals[row.kind as DecoyKind]();
  });
}
