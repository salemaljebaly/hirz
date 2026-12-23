import { type AnswerInput, contract } from "@hirz/contracts";
import { hashToken, newToken } from "@hirz/crypto";
import { connections, gatewayInstances, gateways, inOrganization, isDuplicate } from "@hirz/db";
import { newKeyPair, newTicket } from "@hirz/tunnel";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Context, Services } from "../core/context";
import { done, notFound, Refusal } from "../core/errors";
import { type Api, open } from "../core/server";
import { relaySecret, silent } from "../core/way";
import { connectionKeepers, inform } from "./notices";

type Row = typeof gateways.$inferSelect;
const quiet = sql`${gateways.seenAt} < now() - ${silent} * interval '1 second'`;
const isLive = (seenAt: Date | null) => !!seenAt && seenAt.getTime() > Date.now() - silent * 1000;

const tell = async (
  { jobs }: Services,
  tx: Context["tx"],
  row: Pick<Row, "id" | "orgId" | "name">,
  kind: "gateway-offline" | "gateway-online",
  since: Date,
) =>
  inform({ tx, jobs }, { orgId: row.orgId, projectId: null }, await connectionKeepers(tx, row.orgId), {
    kind,
    about: `${row.id}/${since.toISOString()}`,
    data: { name: row.name, place: row.name },
    page: "/gateways",
  });

/** Says once when the last instance of a gateway has fallen silent, and forgets instances that never came back. */
export async function watchGateways(services: Services) {
  const { system, app } = services;
  await system.delete(gatewayInstances).where(sql`${gatewayInstances.seenAt} < now() - interval '1 day'`);
  const rows = await system
    .select()
    .from(gateways)
    .where(and(isNull(gateways.offlineSince), quiet));
  for (const { id, orgId } of rows)
    await inOrganization(app, orgId, async (tx) => {
      const [row] = await tx
        .update(gateways)
        .set({ offlineSince: sql`${gateways.seenAt}` })
        .where(and(eq(gateways.id, id), isNull(gateways.offlineSince), quiet))
        .returning();
      if (row) await tell(services, tx, row, "gateway-offline", row.offlineSince!);
    }).catch((error) => services.log.error("A gateway could not be looked at", { gateway: id, error }));
}

export function gatewaysModule(api: Api) {
  const { services } = api;
  const { system, app, keys, settings } = services;
  const show = async (ctx: Context, rows: Row[]): Promise<AnswerInput<typeof contract.gateways.update>[]> => {
    if (!rows.length) return [];
    const ids = rows.map(({ id }) => id);
    const [instances, uses] = [
      await ctx.tx
        .select()
        .from(gatewayInstances)
        .where(inArray(gatewayInstances.gatewayId, ids))
        .orderBy(asc(gatewayInstances.connectedAt)),
      await ctx.tx
        .select({ id: connections.gatewayId, count: sql<number>`count(*)::int` })
        .from(connections)
        .where(inArray(connections.gatewayId, ids))
        .groupBy(connections.gatewayId),
    ];
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      hint: row.hint,
      online: !row.offlineSince && isLive(row.seenAt),
      offlineSince: row.offlineSince?.toISOString() ?? null,
      seenAt: row.seenAt?.toISOString() ?? null,
      instances: instances
        .filter(({ gatewayId }) => gatewayId === row.id)
        .map((one) => ({
          id: one.id,
          name: one.name,
          version: one.version,
          address: one.address,
          online: !!one.relay && isLive(one.seenAt),
          connectedAt: one.connectedAt.toISOString(),
          seenAt: one.seenAt.toISOString(),
        })),
      uses: uses.find(({ id }) => id === row.id)?.count ?? 0,
      createdAt: row.createdAt.toISOString(),
    }));
  };
  const showOne = async (ctx: Context, row: Row) => (await show(ctx, [row]))[0]!;
  const rowOf = async (ctx: Context, id: string) => {
    const [row] = await ctx.tx.select().from(gateways).where(sql`${gateways.id}::text = ${id}`).for("update");
    if (!row) throw notFound("The gateway");
    return row;
  };
  const sameName = (error: unknown): never => {
    if (isDuplicate(error)) throw new Refusal("already_exists", "There is a gateway with this name.");
    throw error;
  };
  const freshToken = () => {
    const token = newToken("hzg");
    return { token, kept: { hash: hashToken(token), hint: token.slice(-4) } };
  };

  api.group("gateways", contract.gateways, {
    list: async (ctx) => ({ items: await show(ctx, await ctx.tx.select().from(gateways).orderBy(asc(gateways.name))) }),
    create: async (ctx, { body }) => {
      const id = Bun.randomUUIDv7();
      const { token, kept } = freshToken();
      const { publicKey, privateKey } = newKeyPair();
      const sealed = await keys.sealFor(ctx.tx, ctx.org.id, privateKey, { gateway: id });
      const [row] = await ctx.tx
        .insert(gateways)
        .values({ id, orgId: ctx.org.id, name: body.name, publicKey, sealed, ...kept })
        .returning()
        .catch(sameName);
      ctx.note({ target: row!.name });
      return { ...(await showOne(ctx, row!)), token };
    },
    update: async (ctx, { params, body }) => {
      const before = await rowOf(ctx, params.gateway);
      const [row] = await ctx.tx
        .update(gateways)
        .set({ name: body.name })
        .where(eq(gateways.id, before.id))
        .returning()
        .catch(sameName);
      ctx.note({ target: before.name, name: row!.name });
      return showOne(ctx, row!);
    },
    newToken: async (ctx, { params }) => {
      const { id, name } = await rowOf(ctx, params.gateway);
      const { token, kept } = freshToken();
      // Whoever runs with the old token is not found any more from now on.
      await ctx.tx.delete(gatewayInstances).where(eq(gatewayInstances.gatewayId, id));
      const [row] = await ctx.tx.update(gateways).set(kept).where(eq(gateways.id, id)).returning();
      ctx.note({ target: name });
      return { ...(await showOne(ctx, row!)), token };
    },
    delete: async (ctx, { params }) => {
      const row = await rowOf(ctx, params.gateway);
      const uses = await ctx.tx.$count(connections, eq(connections.gatewayId, row.id));
      if (uses)
        throw new Refusal("in_use", "Connections go through this gateway. Give them another way first.", { uses });
      await ctx.tx.delete(gateways).where(eq(gateways.id, row.id));
      ctx.note({ target: row.name });
      return done;
    },
    hello: open(async (ctx, { body }) => {
      const [gateway] = await system
        .select()
        .from(gateways)
        .where(eq(gateways.hash, hashToken(body.token)));
      if (!gateway) throw new Refusal("not_signed_in", "This is not the token of a gateway.");
      const publicKey = Buffer.from(body.publicKey, "base64");
      const relay = settings.HIRZ_RELAY_URL ?? null;
      const id = await inOrganization(app, gateway.orgId, async (tx) => {
        const mine = and(eq(gatewayInstances.gatewayId, gateway.id), eq(gatewayInstances.publicKey, publicKey));
        if (body.leaving) {
          const [gone] = await tx.delete(gatewayInstances).where(mine).returning({ id: gatewayInstances.id });
          return gone?.id ?? gateway.id;
        }
        const now = {
          name: body.name,
          version: body.version,
          address: ctx.request.ip,
          ...(relay && { relay }),
          ...(body.connected && { seenAt: new Date() }),
        };
        const [row] = await tx
          .insert(gatewayInstances)
          .values({ orgId: gateway.orgId, gatewayId: gateway.id, publicKey, relay: "", ...now })
          .onConflictDoUpdate({ target: [gatewayInstances.gatewayId, gatewayInstances.publicKey], set: now })
          .returning({ id: gatewayInstances.id });
        if (body.connected) {
          const [before] = await tx.select().from(gateways).where(eq(gateways.id, gateway.id)).for("update");
          await tx.update(gateways).set({ seenAt: new Date(), offlineSince: null }).where(eq(gateways.id, gateway.id));
          if (before?.offlineSince) await tell(services, tx, before, "gateway-online", before.offlineSince);
        }
        return row!.id;
      });
      return {
        instance: id,
        relay,
        ticket: newTicket(relaySecret(settings), "serve", id, 3600),
        serverKey: gateway.publicKey.toString("base64"),
      };
    }),
  });
}
