import { X509Certificate } from "node:crypto";
import { openingFor, pfxOf, readCertificate, type Seen, servedAt, typeOf } from "@hirz/certificates";
import { type DeliveryKind, type DeliveryState, deliveryFacts, deliveryKinds } from "@hirz/contracts";
import {
  certificateDeliveries,
  certificates,
  certificateVersions,
  connections,
  type PlacedCertificate,
  type Transaction,
} from "@hirz/db";
import { type Bundle, type Destination, ProviderError, type Shown } from "@hirz/providers";
import { destination } from "@hirz/providers/services";
import { and, eq, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { asSystem } from "../../../core/as-system";
import type { Context, Services } from "../../../core/context";
import { Refusal } from "../../../core/errors";
import { openHidden } from "../../../core/hidden";
import { inUse } from "../../../core/server-people";
import { wayOf } from "../../../core/way";
import { type ConnectionRow, reasonOf, serviceOf } from "../../connections";
import { adminsOf, inform } from "../../notices";
import { type CertificateRow, certificatePlace, chainParts } from "../issue";

export type DeliveryRow = typeof certificateDeliveries.$inferSelect;
/** Something that a person has to decide or to fix. */
class Stuck extends Error {}
/** It may be right in a moment, and nobody has to do anything for that. */
class Later extends Error {}

const plain = (text: string) => text.replace(/[^0-9a-f]/gi, "").toLowerCase();
const number = (text: string) => plain(text).replace(/^0+/, "");
type Marks = Pick<PlacedCertificate, "print" | "sha1" | "serial" | "endsAt">;
const marksOf = (pem: string, { fingerprint, serial, until }: Seen): Marks => ({
  print: fingerprint,
  sha1: plain(new X509Certificate(pem).fingerprint),
  serial,
  endsAt: until.toISOString(),
});
/** Whether a place shows this certificate, as far as the place tells. The surest sign that there is decides. */
export function fits(shown: Shown, marks: Marks, isLast = false): boolean {
  if (shown.pem)
    try {
      return readCertificate(shown.pem).fingerprint === marks.print;
    } catch {
      return false;
    }
  if (shown.sha256) return plain(shown.sha256) === plain(marks.print);
  if (shown.sha1) return plain(shown.sha1) === marks.sha1;
  if (shown.serial) return number(shown.serial) === number(marks.serial);
  if (shown.endsAt) return Math.abs(shown.endsAt.getTime() - Date.parse(marks.endsAt)) < 2000;
  return !!shown.ours && isLast;
}
/** What is there, for people. */
export function describe(shown: Shown) {
  let seen: Seen | undefined;
  try {
    if (shown.pem) seen = readCertificate(shown.pem);
  } catch {}
  return {
    name: seen?.names[0] ?? seen?.subject.commonName ?? shown.name ?? null,
    endsAt: (seen?.until ?? shown.endsAt)?.toISOString() ?? null,
    serial: seen?.serial ?? shown.serial ?? null,
  };
}
const another = (shown: Shown) => {
  const { name, endsAt } = describe(shown);
  return [name ?? "one without a name", endsAt && `good until ${endsAt.slice(0, 10)}`].filter(Boolean).join(", ");
};

/** The version that counts, with its key. Nothing when there is none that could be sent. */
export async function bundleOf(ctx: Context, row: CertificateRow): Promise<(Bundle & { marks: Marks }) | undefined> {
  const [version] = await ctx.tx
    .select()
    .from(certificateVersions)
    .where(and(eq(certificateVersions.certificateId, row.id), eq(certificateVersions.version, row.version)));
  if (!version?.certificate || !version.sealed) return;
  const { certificate, sealed } = version;
  const place = certificatePlace(row.id, row.version);
  const key = (await ctx.project.keys(sealed)).open(sealed, place).toString("utf8");
  const { chain } = chainParts(version.chain);
  const seen = readCertificate(certificate);
  return {
    ...{ version: row.version, names: row.names, keyKind: row.keyKind },
    ...{ certificate, chain, key, serial: seen.serial, fingerprint: seen.fingerprint, endsAt: seen.until },
    pfx: async (password) => Buffer.from(await pfxOf({ certificate, chain, key }, password)).toString("base64"),
    marks: marksOf(certificate, seen),
  };
}
export async function destinationOf(
  services: Services,
  tx: Transaction,
  connection: ConnectionRow,
  to: { id: string; kind: string; settings: Record<string, unknown> },
  keyKind: string,
): Promise<Destination> {
  const kind = to.kind as DeliveryKind;
  const settings = deliveryKinds[kind].settings.parse(to.settings);
  return destination(kind, await serviceOf(services, tx, connection), settings as never, { id: to.id, keyKind });
}

type Outcome = {
  state: DeliveryState;
  problem: string | null;
  /** Seconds until the next try. */
  wait: number | null;
  denied?: boolean;
  looked?: boolean;
  /** Whoever did it knows. */
  quiet?: boolean;
  /** A version arrived that was not there before. */
  arrived?: boolean;
};
const backoff = (failures: number) => Math.min(3600, 30 * 2 ** Math.min(failures, 7));
function outcomeOf(error: unknown, failures: number): Outcome {
  if (error instanceof Later) return { state: "trying", problem: error.message, wait: backoff(failures) };
  if (error instanceof Stuck) return { state: "stuck", problem: error.message, wait: 3600 };
  const problem = reasonOf(error);
  if (error instanceof ProviderError) {
    if (error.limited) return { state: "trying", problem, wait: Math.min(3600, error.wait ?? 60) };
    if (error.denied) return { state: "stuck", problem, wait: 3600, denied: true };
    if (error.unknown || error.mayPass) return { state: "trying", problem, wait: backoff(failures) };
  }
  return { state: "stuck", problem, wait: 3600 };
}

const who = ({ id }: DeliveryRow) => ({ id, name: "Certificate delivery" });
const askedName = (row: CertificateRow) => {
  const host = row.names.find((name) => typeOf(name) === "dns");
  // Somebody who asks for a name below the star gets it.
  return host?.replace(/^\*/, "hirz");
};

/** Whether the address really shows it, the way everybody else sees it. */
async function needServed(
  services: Services,
  row: DeliveryRow,
  connection: ConnectionRow,
  to: CertificateRow,
  print: string,
  rounds: number,
) {
  const [, host = "", port = ""] = /^\[?(.+?)\]?:(\d+)$/.exec(row.address!) ?? [];
  const { reach } = await wayOf(services, connection);
  let seen: string | undefined;
  for (let round = 0; round < rounds; round++) {
    if (round) await Bun.sleep(5000);
    const got = await servedAt({
      ...{
        reach: () => reach(host, Number(port)),
        serverName: askedName(to) ?? host,
        opening: openingFor(Number(port)),
      },
      patience: connection.gatewayId ? 12_000 : 5000,
    });
    if (got.state === "found") {
      const all = got.chains.map(([own]) => readCertificate(own!));
      if (all.some(({ fingerprint }) => fingerprint === print)) return;
      seen = `${row.address} still shows another certificate, good until ${all[0]!.until.toISOString().slice(0, 10)}.`;
    } else seen = got.state === "plain" ? `${row.address} shows no certificate.` : `Nobody answers at ${row.address}.`;
  }
  throw new Later(`It was sent, but ${seen} The old one stays until the new one is seen there.`);
}

/** One delivery, from looking to taking away the old one. */
async function bring(services: Services, row: DeliveryRow, looks: number): Promise<Outcome | undefined> {
  const { system } = services;
  const found = await asSystem(services, row, who(row), async (ctx) => {
    const [certificate] = await ctx.tx.select().from(certificates).where(eq(certificates.id, row.certificateId));
    const [connection] = await ctx.tx.select().from(connections).where(eq(connections.id, row.connectionId));
    if (!certificate || !connection) return;
    if (connection.projects && !connection.projects.includes(row.projectId))
      throw new Refusal("not_allowed", "The connection may not be used by this project any more.");
    const bundle = await bundleOf(ctx, certificate);
    const settings = { ...row.settings, ...(await openHidden(services, ctx.tx, row.orgId, row)) };
    const to = await destinationOf(services, ctx.tx, connection, { ...row, settings }, certificate.keyKind);
    return { certificate, connection, bundle, to };
  });
  if (!found) return;
  const { certificate, connection, bundle, to } = found;
  const { title } = deliveryFacts(row.kind);
  if (certificate.state === "revoked")
    return {
      ...{ state: "stuck", wait: null, quiet: true },
      problem: "The certificate was revoked, so it is not sent any more. What is there stays until a new one comes.",
    };
  if (!bundle) {
    if (!certificate.version) return { state: "waiting", problem: null, wait: null };
    throw new Stuck("Its private key is not here, so it cannot be sent.");
  }

  let { placed } = row;
  const save = async (next: PlacedCertificate[]) => {
    placed = next;
    await system.update(certificateDeliveries).set({ placed }).where(eq(certificateDeliveries.id, row.id));
  };
  const last = () => placed.at(-1);
  const isThere = (shown: Shown | undefined) =>
    !!shown && fits(shown, bundle.marks, last()?.version === bundle.version);

  const own = placed.find(({ version }) => version === bundle.version);
  const now = await to.serving(last()?.ref);
  let arrived = false;
  if (!isThere(now) || !own?.usedAt) {
    const isOurs = !!now && (isThere(now) || placed.some((one) => fits(now, one, one === last())));
    if (now && !isOurs && !row.replaces)
      throw new Stuck(
        placed.length
          ? `Somebody has put another certificate there: ${another(now)}. Send it again if this one should take its place.`
          : `There is another certificate already: ${another(now)}. Send it again if this one should take its place.`,
      );
    // Written down before it is used, so that it is never forgotten there.
    const ref = await to.put(bundle, last()?.ref);
    const entry: PlacedCertificate = { version: bundle.version, ref, ...bundle.marks };
    const others = placed.filter(({ version }) => version !== bundle.version);
    await save([...others, entry]);
    await to.use?.(
      ref,
      others.map((one) => one.ref),
    );
    await save([...others, { ...entry, usedAt: own?.usedAt ?? new Date().toISOString() }]);
    // What is there now decides, and not what the service said.
    for (let round = 0; ; round++) {
      const after = await to.serving(ref);
      if (isThere(after)) break;
      if (round === 5) throw new Later(`${title} took it, and still shows ${after ? another(after) : "none"}.`);
      await Bun.sleep(1000 * (round + 1));
    }
    arrived = !own?.usedAt;
  }
  if (row.address) await needServed(services, row, connection, certificate, bundle.fingerprint, looks);

  // Only now does the old one go, and only when it is one of ours.
  const left: PlacedCertificate[] = [];
  for (const old of placed.filter(({ version }) => version !== bundle.version))
    try {
      await to.remove?.(old.ref);
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      left.push(old);
    }
  await save([...left, last()!]);
  return { state: "there", problem: null, wait: left.length ? 600 : null, looked: true, arrived };
}

const free = or(isNull(certificateDeliveries.busyUntil), lt(certificateDeliveries.busyUntil, sql`now()`));
const running = and(free, inUse(sql`${certificateDeliveries.orgId}`));
/**
 * Sends one certificate to one place, and again when a new version came
 * meanwhile. A program may take some seconds to show it, so its address is
 * asked again and again, for a minute.
 */
export async function runDelivery(services: Services, { id }: { id: string }, looks = 12) {
  const { system } = services;
  for (let round = 0; round < 5; round++) {
    const [row] = await system
      .update(certificateDeliveries)
      .set({ busyUntil: sql`now() + interval '26 minutes'`, state: "running" })
      .where(and(eq(certificateDeliveries.id, id), running))
      .returning();
    if (!row) return;
    const [before] = await system
      .select({ version: certificates.version })
      .from(certificates)
      .where(eq(certificates.id, row.certificateId));
    let outcome: Outcome;
    try {
      const result = await bring(services, row, looks);
      if (!result) {
        await system.update(certificateDeliveries).set({ busyUntil: null }).where(eq(certificateDeliveries.id, id));
        return;
      }
      outcome = result;
    } catch (error) {
      if (
        !(
          error instanceof ProviderError ||
          error instanceof Refusal ||
          error instanceof Stuck ||
          error instanceof Later
        )
      )
        services.log.error("A certificate could not be sent", { delivery: id, error });
      outcome = outcomeOf(error, row.failures + 1);
    }
    const failures = outcome.state === "trying" || outcome.state === "stuck" ? row.failures + 1 : 0;
    await report(services, row, outcome, failures);
    const [now] = await system
      .update(certificateDeliveries)
      .set({
        busyUntil: null,
        state: outcome.state,
        problem: outcome.problem?.slice(0, 500) ?? null,
        failures,
        nextTryAt: outcome.wait === null ? null : sql`now() + make_interval(secs => ${outcome.wait})`,
        ...(outcome.looked && { checkedAt: new Date(), replaces: false }),
        ...(outcome.arrived && { deliveredAt: new Date() }),
      })
      .where(eq(certificateDeliveries.id, id))
      .returning({
        version: sql<number>`(select c.version from certificates c where c.id = certificate_deliveries.certificate_id)`,
      });
    if (!now || now.version === before?.version) return;
  }
}

const patience = 4;
/** People hear once that it does not arrive, and once more when it does. A place that is down for a moment is no news. */
async function report(services: Services, row: DeliveryRow, outcome: Outcome, failures: number) {
  const { state, problem, arrived, denied } = outcome;
  const bad = (state === "stuck" && !outcome.quiet) || (state === "trying" && failures >= patience);
  const tells = arrived || (bad ? !row.reportedAt : state === "there" && row.reportedAt);
  if (tells)
    await asSystem(services, row, { ...who(row), action: "certificates.delivered" }, async (ctx) => {
      const [found] = await ctx.tx
        .select({ certificate: certificates, connection: connections })
        .from(certificateDeliveries)
        .innerJoin(certificates, eq(certificates.id, certificateDeliveries.certificateId))
        .innerJoin(connections, eq(connections.id, certificateDeliveries.connectionId))
        .where(eq(certificateDeliveries.id, row.id));
      if (!found) return;
      const { certificate, connection } = found;
      const { name, version } = certificate;
      const about = { id: row.id, name, certificate: certificate.id, version, kind: row.kind, to: connection.name };
      ctx.note({ target: name, to: connection.name, version, ...(problem && { problem }) });
      if (arrived) ctx.emit("certificate.delivered", about);
      if (!bad && !row.reportedAt) return;
      const reportedAt = bad ? new Date() : null;
      await ctx.tx.update(certificateDeliveries).set({ reportedAt }).where(eq(certificateDeliveries.id, row.id));
      if (!bad) return ctx.emit("delivery.recovered", about);
      ctx.emit("delivery.failed", { ...about, problem: problem ?? "" });
      const { name: project, slug } = ctx.project.row;
      const to = { tx: ctx.tx, jobs: services.jobs };
      await inform(to, row, await adminsOf(ctx.tx, row.projectId), {
        kind: "delivery-failed",
        about: `${row.id}/${reportedAt!.toISOString()}`,
        data: { name, to: connection.name, project, place: project, reason: problem ?? "" },
        page: `/projects/${slug}/certificates?certificate=${certificate.id}`,
      });
    });
  if (denied) await services.jobs.send(services.system, "connections.check", { id: row.connectionId });
}

/** A new version came, or this one does not count any more. It goes out once the caller's work is stored. */
export async function wakeDeliveries({ tx, services }: Pick<Context, "tx" | "services">, certificate: string) {
  const rows = await tx
    .update(certificateDeliveries)
    .set({ nextTryAt: sql`now()` })
    .where(eq(certificateDeliveries.certificateId, certificate))
    .returning({ id: certificateDeliveries.id });
  for (const { id } of rows) await services.jobs.send(tx, "certificates.deliver", { id });
}

/** Every minute: those whose time has come, those that were given up in the middle, and a look at all others now and then. */
export async function dueDeliveries({ system, jobs }: Services) {
  const rows = await system
    .select({ id: certificateDeliveries.id })
    .from(certificateDeliveries)
    .where(
      and(
        running,
        or(
          and(isNotNull(certificateDeliveries.nextTryAt), lte(certificateDeliveries.nextTryAt, sql`now()`)),
          and(
            eq(certificateDeliveries.state, "there"),
            lt(certificateDeliveries.checkedAt, sql`now() - interval '6 hours'`),
          ),
          eq(certificateDeliveries.state, "running"),
        ),
        inArray(certificateDeliveries.projectId, sql`(select p.id from projects p where p.deleted_at is null)`),
      ),
    )
    .limit(500);
  for (const row of rows) await jobs.send(system, "certificates.deliver", row);
}
