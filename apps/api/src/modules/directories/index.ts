import { type AnswerInput, contract, directorySettings } from "@hirz/contracts";
import { hashToken, newToken } from "@hirz/crypto";
import { directories, directoryPeople, groups } from "@hirz/db";
import { asc, eq, sql } from "drizzle-orm";
import type { Context } from "../../core/context";
import { done, notFound, Refusal } from "../../core/errors";
import { mayGive, organizationRole } from "../../core/give";
import { keepHidden, openHidden, readSettingsOf, sealHidden, split } from "../../core/hidden";
import type { Api } from "../../core/server";
import { hintOf } from "../tokens";
import { type Directory, groupMark } from "./people";
import { scim } from "./scim";

export function directoriesModule(api: Api) {
  const { services } = api;
  scim(api);
  const show = async (ctx: Context, row: Directory): Promise<AnswerInput<typeof contract.directories.sync>> => ({
    id: row.id,
    kind: row.kind,
    name: row.name,
    settings: row.settings,
    hasSecret: !!row.sealed,
    role: row.role,
    hint: row.hint,
    address: row.kind === "scim" ? `${services.settings.HIRZ_URL}/scim/v2` : null,
    people: await ctx.tx.$count(directoryPeople, eq(directoryPeople.directoryId, row.id)),
    groups: await ctx.tx.$count(groups, sql`${groups.externalId} like ${`${groupMark(row, "")}%`}`),
    lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
  });
  const directoryOf = async (ctx: Context, id: string) => {
    const [row] = await ctx.tx.select().from(directories).where(sql`${directories.id}::text = ${id}`).for("update");
    if (!row) throw notFound("The directory");
    return row;
  };
  const mayMap = async (ctx: Context, role: string) =>
    mayGive(ctx, (await organizationRole(ctx.tx, role)).rules, "organization");
  const tokenFor = (kind: string) => {
    const token = kind === "scim" ? newToken("hzd") : null;
    return { token, stored: token ? { tokenHash: hashToken(token), hint: hintOf(token) } : {} };
  };

  api.group("directories", contract.directories, {
    list: async (ctx) => {
      const items = [];
      for (const row of await ctx.tx.select().from(directories).orderBy(asc(directories.name)))
        items.push(await show(ctx, row));
      return { items };
    },
    create: async (ctx, { body }) => {
      await mayMap(ctx, body.role);
      const id = Bun.randomUUIDv7();
      const type = directorySettings[body.kind];
      const { shown, hidden } = split(type, readSettingsOf(type, body.settings));
      const { token, stored } = tokenFor(body.kind);
      const [row] = await ctx.tx
        .insert(directories)
        .values({
          id,
          orgId: ctx.org.id,
          kind: body.kind,
          name: body.name,
          role: body.role,
          settings: shown,
          sealed: await sealHidden(services, ctx.tx, ctx.org.id, id, hidden),
          ...stored,
        })
        .returning();
      ctx.note({ target: body.name, kind: body.kind, role: body.role, settings: shown });
      return { ...(await show(ctx, row!)), token };
    },
    update: async (ctx, { params, body: { settings, newToken: again, ...body } }) => {
      const old = await directoryOf(ctx, params.directory);
      await mayMap(ctx, body.role ?? old.role);
      const type = directorySettings[old.kind];
      let next = {};
      if (settings) {
        const now = await openHidden(services, ctx.tx, ctx.org.id, old);
        const { shown, hidden } = split(type, readSettingsOf(type, keepHidden(type, old.settings, now, settings)));
        next = { settings: shown, sealed: await sealHidden(services, ctx.tx, ctx.org.id, old.id, hidden) };
      }
      const { token, stored } = tokenFor(again ? old.kind : "");
      const [row] = await ctx.tx
        .update(directories)
        .set({ ...body, ...next, ...stored, lastError: null })
        .where(eq(directories.id, old.id))
        .returning();
      ctx.note({ target: old.name, ...body, newToken: !!again });
      return { ...(await show(ctx, row!)), token };
    },
    sync: async (ctx, { params }) => {
      const row = await directoryOf(ctx, params.directory);
      if (row.kind !== "github") throw new Refusal("invalid_request", "This directory sends its messages by itself.");
      ctx.note({ target: row.name });
      await ctx.services.jobs.send(ctx.tx, "directories.sync", { id: row.id });
      return show(ctx, row);
    },
    delete: async (ctx, { params }) => {
      const row = await directoryOf(ctx, params.directory);
      const like = `${groupMark(row, "")}%`;
      await ctx.tx.update(groups).set({ externalId: null }).where(sql`${groups.externalId} like ${like}`);
      await ctx.tx.delete(directories).where(eq(directories.id, row.id));
      ctx.note({ target: row.name });
      return done;
    },
  });
}
