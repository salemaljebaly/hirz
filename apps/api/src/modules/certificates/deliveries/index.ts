import { type AnswerInput, type ConnectionKind, contract, type DeliveryKind, deliveryFacts } from "@hirz/contracts";
import { certificateDeliveries, certificates, connections } from "@hirz/db";
import type { Shown } from "@hirz/providers";
import { deliveryChoices } from "@hirz/providers/services";
import { and, asc, eq, type SQL, sql } from "drizzle-orm";
import type { Context } from "../../../core/context";
import { done, notFound, Refusal } from "../../../core/errors";
import { openHidden, readSettingsOf, sealHidden, split } from "../../../core/hidden";
import type { Api } from "../../../core/server";
import { type ConnectionRow, connectionFor, patient, serviceOf, toRefusal } from "../../connections";
import { wrong } from "../authorities";
import { type CertificateRow, certificateOf, taken } from "../issue";
import { bundleOf, type DeliveryRow, describe, destinationOf, fits } from "./engine";

type Values = Record<string, unknown>;
type Where = { kind: DeliveryKind; connection: string; settings: Values };
/** Room for the number of a version behind the name. */
const forVersion = 6;
/** A name that every one of these services takes. */
function nameFor(row: CertificateRow, length: number) {
  const name = row.name
    .toLowerCase()
    .replace(/^\*\./, "wildcard-")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return (/^[a-z]/.test(name) ? name : `cert-${name}`).slice(0, length).replace(/-+$/, "");
}
const placeKey = (kind: string, connection: string, settings: Values) =>
  JSON.stringify([
    kind,
    connection,
    ...deliveryFacts(kind)
      .place(settings)
      .map((one) => one ?? ""),
  ]);

export function deliveryRoutes(api: Api) {
  const { services } = api;
  /** Settings as they will be kept, with a name that stays where nobody has typed one. */
  function ready(row: CertificateRow, kind: DeliveryKind, given: Values): Values {
    const { settings: type, nameLength = 63 } = deliveryFacts(kind);
    const settings = readSettingsOf(type, given) as Values;
    if (!("name" in type.shape)) return settings;
    const most = nameLength - forVersion;
    const { name = nameFor(row, most) } = settings as { name?: string };
    if (name.length > most) throw wrong("settings.name", `At most ${most} characters.`);
    return { ...settings, name };
  }
  async function needConnection(ctx: Context, id: string, kind: DeliveryKind): Promise<ConnectionRow> {
    const row = await connectionFor(ctx, id);
    const { title, connection } = deliveryFacts(kind);
    if (!connection.includes(row.kind as ConnectionKind))
      throw wrong("connection", `${title} needs another connection.`);
    return row;
  }
  function needFit(row: CertificateRow, kind: DeliveryKind) {
    const { title, keyKinds } = deliveryFacts(kind);
    if (!row.hasKey && row.version)
      throw new Refusal("invalid_request", "The private key of this certificate is not here, so it cannot be sent.");
    if (!keyKinds.includes(row.keyKind))
      throw new Refusal("invalid_request", `${title} does not take a key of the kind ${row.keyKind}.`);
  }
  /** What is there now, asked with the rights of the connection. */
  async function look(ctx: Context, row: CertificateRow, { kind, connection: id, settings }: Where, delivery = "") {
    const connection = await needConnection(ctx, id, kind);
    needFit(row, kind);
    const full = ready(row, kind, settings);
    await patient(ctx.tx);
    let now: Shown | undefined;
    try {
      const to = await destinationOf(services, ctx.tx, connection, { id: delivery, kind, settings: full }, row.keyKind);
      now = await to.serving(undefined);
    } catch (error) {
      toRefusal(error);
    }
    const bundle = now && (await bundleOf(ctx, row));
    return { full, connection, now: now ? { ...describe(now), same: !!bundle && fits(now, bundle.marks) } : null };
  }
  const refuseOther = ({ name, endsAt }: { name: string | null; endsAt: string | null }) =>
    new Refusal(
      "conflict",
      `There is another certificate already: ${[name ?? "one without a name", endsAt && `good until ${endsAt.slice(0, 10)}`].filter(Boolean).join(", ")}. Say that this one may take its place.`,
      { name, endsAt },
    );

  type Listed = AnswerInput<typeof contract.certificateDeliveries.list>["items"][number];
  const show = async (ctx: Context, where?: SQL): Promise<Listed[]> => {
    const rows = await ctx.tx
      .select({
        row: certificateDeliveries,
        certificate: { id: certificates.id, name: certificates.name },
        connection: { id: connections.id, name: connections.name },
      })
      .from(certificateDeliveries)
      .innerJoin(certificates, eq(certificates.id, certificateDeliveries.certificateId))
      .innerJoin(connections, eq(connections.id, certificateDeliveries.connectionId))
      .where(and(eq(certificateDeliveries.projectId, ctx.project.row.id), where))
      .orderBy(asc(certificates.name), asc(certificateDeliveries.createdAt));
    return rows.map(({ row, certificate, connection }) => {
      const last = row.placed.at(-1);
      return {
        id: row.id,
        certificate,
        kind: row.kind as DeliveryKind,
        connection,
        settings: row.settings,
        hasSecret: !!row.sealed,
        address: row.address,
        state: row.state,
        problem: row.problem,
        version: row.placed.findLast(({ usedAt }) => usedAt)?.version ?? null,
        leftovers: last?.usedAt ? row.placed.length - 1 : 0,
        deliveredAt: row.deliveredAt?.toISOString() ?? null,
        checkedAt: row.checkedAt?.toISOString() ?? null,
        nextTryAt: row.nextTryAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      };
    });
  };
  const one = async (ctx: Context, id: string) => (await show(ctx, eq(certificateDeliveries.id, id)))[0]!;
  /** A delivery counts by its certificate. Whoever may not see that one does not see this. */
  async function deliveryOf(ctx: Context, id: string, action: "certificates.keys" | "certificates.issue") {
    const [row] = await ctx.tx
      .select()
      .from(certificateDeliveries)
      .where(
        and(eq(certificateDeliveries.projectId, ctx.project.row.id), sql`${certificateDeliveries.id}::text = ${id}`),
      )
      .for("update");
    if (!row) throw notFound("The place");
    return { row, certificate: (await certificateOf(ctx, row.certificateId, action)).row };
  }
  const start = (ctx: Context, { id }: Pick<DeliveryRow, "id">) =>
    services.jobs.send(ctx.tx, "certificates.deliver", { id });
  const samePlace = taken("another certificate that is sent to this place", "of its own");

  api.group("certificateDeliveries", contract.certificateDeliveries, {
    list: async (ctx, { query }) => {
      const only = query.certificate;
      const items = await show(ctx, only ? sql`${certificateDeliveries.certificateId}::text = ${only}` : undefined);
      return { items };
    },
    look: async (ctx, { params, body }) => {
      const { row } = await certificateOf(ctx, params.certificate, "certificates.keys");
      return { now: (await look(ctx, row, body)).now };
    },
    choices: async (ctx, { params, body }) => {
      const connection = await needConnection(ctx, params.connection, body.kind);
      await patient(ctx.tx);
      try {
        const from = await serviceOf(services, ctx.tx, connection);
        return { items: await deliveryChoices(body.kind, from, body.field, body.settings) };
      } catch (error) {
        return toRefusal(error);
      }
    },
    create: async (ctx, { params, body }) => {
      const { row } = await certificateOf(ctx, params.certificate, "certificates.keys");
      if (row.state === "revoked") throw new Refusal("conflict", "This certificate was revoked.");
      const id = Bun.randomUUIDv7();
      const { full, connection, now } = await look(ctx, row, body, id);
      if (now && !now.same && !body.replace) throw refuseOther(now);
      const { shown, hidden } = split(deliveryFacts(body.kind).settings, full);
      await ctx.tx
        .insert(certificateDeliveries)
        .values({
          ...{ id, orgId: ctx.org.id, projectId: ctx.project.row.id, certificateId: row.id },
          ...{ connectionId: connection.id, kind: body.kind, settings: shown, address: body.address },
          sealed: await sealHidden(services, ctx.tx, ctx.org.id, id, hidden),
          place: placeKey(body.kind, connection.id, full),
          replaces: body.replace,
        })
        .catch(samePlace);
      ctx.note({ target: row.name, kind: body.kind, to: connection.name, settings: shown });
      await start(ctx, { id });
      return one(ctx, id);
    },
    update: async (ctx, { params, body }) => {
      const { row: old, certificate } = await deliveryOf(ctx, params.delivery, "certificates.keys");
      const kind = old.kind as DeliveryKind;
      const { settings: type } = deliveryFacts(kind);
      const kept = await openHidden(services, ctx.tx, ctx.org.id, old);
      const settings = { ...kept, ...(body.settings ?? old.settings) };
      const connectionId = body.connection ?? old.connectionId;
      const place = placeKey(kind, connectionId, ready(certificate, kind, settings));
      const moved = place !== old.place;
      // A command or a password may be wrong because the place cannot be reached. Then it is only stored.
      const { full, connection, now } = moved
        ? await look(ctx, certificate, { kind, connection: connectionId, settings }, old.id)
        : {
            full: ready(certificate, kind, settings),
            connection: await needConnection(ctx, connectionId, kind),
            now: null,
          };
      if (now && !now.same && !body.replace) throw refuseOther(now);
      const { shown, hidden } = split(type, full);
      await ctx.tx
        .update(certificateDeliveries)
        .set({
          ...{ connectionId: connection.id, settings: shown, place, state: "waiting", nextTryAt: null },
          sealed: await sealHidden(services, ctx.tx, ctx.org.id, old.id, hidden),
          ...(body.address !== undefined && { address: body.address }),
          ...(body.replace && { replaces: true }),
          // What is at the old place stays there, and is not ours any more. At the same place it is written once more.
          placed: moved ? [] : old.placed.map(({ usedAt: _, ...rest }) => rest),
        })
        .where(eq(certificateDeliveries.id, old.id))
        .catch(samePlace);
      ctx.note({ target: certificate.name, kind, to: connection.name, settings: shown });
      await start(ctx, old);
      return one(ctx, old.id);
    },
    run: async (ctx, { params }) => {
      const { row, certificate } = await deliveryOf(ctx, params.delivery, "certificates.issue");
      ctx.note({ target: certificate.name, kind: row.kind });
      await ctx.tx
        .update(certificateDeliveries)
        .set({
          ...{ replaces: true, nextTryAt: sql`now()`, state: row.state === "running" ? "running" : "waiting" },
          placed: row.placed.map(({ usedAt: _, ...rest }) => rest),
        })
        .where(eq(certificateDeliveries.id, row.id));
      await start(ctx, row);
      return one(ctx, row.id);
    },
    delete: async (ctx, { params }) => {
      const { row, certificate } = await deliveryOf(ctx, params.delivery, "certificates.issue");
      ctx.note({ target: certificate.name, kind: row.kind });
      await ctx.tx.delete(certificateDeliveries).where(eq(certificateDeliveries.id, row.id));
      return done;
    },
  });
}
