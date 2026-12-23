import { type AnswerInput, type CertificateSearchKind, contract, searchSettings } from "@hirz/contracts";
import { certificatePlaces, certificateSearches, connections, gateways, isDuplicate } from "@hirz/db";
import { and, asc, eq, type SQL, sql } from "drizzle-orm";
import type { Context } from "../../../core/context";
import { done, notFound, Refusal } from "../../../core/errors";
import { readSettingsOf } from "../../../core/hidden";
import type { Api } from "../../../core/server";
import { connectionFor } from "../../connections";
import { wrong } from "../authorities";
import { forgetLost, type SearchRow } from "./run";
import { TargetProblem, targetsOf } from "./targets";

type Shown = AnswerInput<typeof contract.certificateSearches.run>;
const kindsOf: Record<CertificateSearchKind, string[]> = {
  network: [],
  kubernetes: ["kubernetes"],
  server: ["ssh", "winrm"],
};

/** What was typed, once it makes sense, and the way that it goes. */
async function checked(ctx: Context, kind: CertificateSearchKind, given: Record<string, unknown>) {
  const settings = readSettingsOf(searchSettings[kind], given) as Record<string, unknown>;
  if (kind === "network") {
    const { targets, ports, gateway } = settings as { targets: string[]; ports: number[]; gateway: string | null };
    try {
      const { ranges } = targetsOf(targets, ports);
      if (ranges && !gateway && !ctx.services.settings.HIRZ_ALLOW_PRIVATE_TARGETS)
        throw wrong(
          "settings.targets",
          "Ranges are looked at through a gateway in your own network. From here only single names and addresses are.",
        );
    } catch (error) {
      if (error instanceof TargetProblem) throw wrong("settings.targets", error.message);
      throw error;
    }
    if (!gateway) return { settings, gatewayId: null, connectionId: null };
    // It leads into a network of the organisation, so this is not for the project alone to decide.
    ctx.need("connections.manage");
    const [row] = await ctx.tx.select().from(gateways).where(eq(gateways.id, gateway));
    if (!row) throw notFound("The gateway");
    return { settings, gatewayId: row.id, connectionId: null };
  }
  const connection = await connectionFor(ctx, String(settings.connection));
  if (!kindsOf[kind].includes(connection.kind))
    throw wrong("settings.connection", "This connection leads to something else.");
  return { settings, gatewayId: null, connectionId: connection.id };
}

export function searchRoutes(api: Api) {
  const { services } = api;
  const show = async (ctx: Context, only?: SQL): Promise<Shown[]> => {
    const rows = await ctx.tx
      .select({
        row: certificateSearches,
        gateway: gateways.name,
        connection: connections.name,
        found: sql<number>`(select count(distinct p.certificate_id)::int from ${certificatePlaces} p where p.search_id = certificate_searches.id)`,
        busy: sql<boolean>`coalesce(${certificateSearches.busyUntil} > now(), false) or coalesce(${certificateSearches.nextRunAt} <= now(), false)`,
      })
      .from(certificateSearches)
      .leftJoin(gateways, eq(gateways.id, certificateSearches.gatewayId))
      .leftJoin(connections, eq(connections.id, certificateSearches.connectionId))
      .where(and(eq(certificateSearches.projectId, ctx.project.row.id), only))
      .orderBy(asc(certificateSearches.name));
    return rows.map(({ row, gateway, connection, found, busy }) => ({
      id: row.id,
      name: row.name,
      kind: row.kind,
      settings: row.settings,
      through: gateway
        ? { kind: "gateway", id: row.gatewayId!, name: gateway }
        : connection
          ? { kind: "connection", id: row.connectionId!, name: connection }
          : null,
      everyHours: row.everyHours,
      busy,
      lastRunAt: row.lastRunAt?.toISOString() ?? null,
      nextRunAt: row.nextRunAt?.toISOString() ?? null,
      looked: row.looked,
      found,
      problem: row.problem,
      createdAt: row.createdAt.toISOString(),
    }));
  };
  const one = async (ctx: Context, id: string) => (await show(ctx, eq(certificateSearches.id, id)))[0]!;
  const searchOf = async (ctx: Context, id: string): Promise<SearchRow> => {
    const [row] = await ctx.tx
      .select()
      .from(certificateSearches)
      .where(
        and(
          eq(certificateSearches.projectId, ctx.project.row.id),
          sql`(${certificateSearches.id}::text = ${id} or ${certificateSearches.name} = ${id})`,
        ),
      )
      .for("update");
    if (!row) throw notFound("The search");
    return row;
  };
  const taken = (name: string) => (error: unknown) => {
    throw isDuplicate(error) ? new Refusal("already_exists", `There is a search ${name} already.`) : error;
  };
  const start = (ctx: Context, id: string) => services.jobs.send(ctx.tx, "certificates.search", { id });

  api.group("certificateSearches", contract.certificateSearches, {
    list: async (ctx) => ({ items: await show(ctx) }),
    create: async (ctx, { body: { name, kind, settings, everyHours } }) => {
      const way = await checked(ctx, kind, settings);
      const [row] = await ctx.tx
        .insert(certificateSearches)
        .values({
          ...{ orgId: ctx.org.id, projectId: ctx.project.row.id, name, kind, everyHours, ...way },
          nextRunAt: sql`now()`,
        })
        .returning()
        .catch(taken(name));
      ctx.note({ target: name, kind });
      await start(ctx, row!.id);
      return one(ctx, row!.id);
    },
    update: async (ctx, { params, body: { name, settings, everyHours } }) => {
      const old = await searchOf(ctx, params.search);
      const way = settings && (await checked(ctx, old.kind, settings));
      const next = everyHours && new Date((old.lastRunAt?.getTime() ?? Date.now()) + everyHours * 3_600_000);
      await ctx.tx
        .update(certificateSearches)
        .set({
          ...(name && { name }),
          ...way,
          ...(everyHours !== undefined && { everyHours, nextRunAt: next || null }),
          // Other places are looked at right away.
          ...(way && { nextRunAt: sql`now()` }),
        })
        .where(eq(certificateSearches.id, old.id))
        .catch(taken(name ?? old.name));
      ctx.note({ target: old.name });
      if (way) await start(ctx, old.id);
      return one(ctx, old.id);
    },
    run: async (ctx, { params }) => {
      const row = await searchOf(ctx, params.search);
      ctx.note({ target: row.name });
      await ctx.tx.update(certificateSearches).set({ nextRunAt: sql`now()` }).where(eq(certificateSearches.id, row.id));
      await start(ctx, row.id);
      return one(ctx, row.id);
    },
    delete: async (ctx, { params }) => {
      const row = await searchOf(ctx, params.search);
      await ctx.tx.delete(certificateSearches).where(eq(certificateSearches.id, row.id));
      await forgetLost(ctx);
      ctx.note({ target: row.name });
      return done;
    },
  });
}
