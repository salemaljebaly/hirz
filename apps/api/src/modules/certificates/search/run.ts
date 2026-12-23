import { openingFor, readCertificate, type Seen, servedAt, typeOf } from "@hirz/certificates";
import type { searchSettings } from "@hirz/contracts";
import { certificatePlaces, certificateSearches, certificates, certificateVersions, connections } from "@hirz/db";
import { ProviderError } from "@hirz/providers";
import { and, eq, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import type { z } from "zod";
import { asSystem } from "../../../core/as-system";
import type { Context, Services } from "../../../core/context";
import { Refusal } from "../../../core/errors";
import { wayOf } from "../../../core/way";
import { reasonOf, serviceOf } from "../../connections";
import { DAY } from "../authorities";
import { addVersion } from "../issue";
import { TargetProblem, targetsOf } from "./targets";

export type SearchRow = typeof certificateSearches.$inferSelect;
type Settings = { [K in keyof typeof searchSettings]: z.output<(typeof searchSettings)[K]> };
const who = { id: "certificate-search", name: "Certificate search" };
const HOUR = 3_600_000;
/** What one search may bring home at a time. */
const most = 5000;
const busy = sql`now() + interval '40 minutes'`;
const free = or(isNull(certificateSearches.busyUntil), lte(certificateSearches.busyUntil, sql`now()`));

/** Something that lies or is served somewhere. */
type Sighting = { place: string; serverName: string; seen: Seen; chain: string };
type Catch = {
  sightings: Sighting[];
  /** Places that answered. What was there before and is not there now is gone. */
  answered: Set<string> | "everything";
  looked: number;
  problem?: string | undefined;
};
const keyOf = (place: string, serverName = "") => `${place} ${serverName}`;

/** Works through a list, so many at once. */
async function each<T>(all: T[], atOnce: number, work: (one: T) => Promise<void>) {
  const left = [...all].reverse();
  const worker = async () => {
    for (let one = left.pop(); one !== undefined; one = left.pop()) await work(one);
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, all.length) }, worker));
}

async function inNetwork(services: Services, row: SearchRow, settings: Settings["network"]): Promise<Catch> {
  const { places } = targetsOf(settings.targets, settings.ports);
  const { reach } = await wayOf(services, row);
  const sightings: Sighting[] = [];
  const answered = new Set<string>();
  let [looked, unread] = [0, 0];
  let away: Error | undefined;
  /** Why it did not even try. This matters when it is the reason that nothing was found. */
  let refused = "";
  await each(places, row.gatewayId ? 32 : 128, async ({ host, port }) => {
    if (away) return;
    const place = host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
    const usual = new Set<string>();
    const look = async (serverName: string) => {
      const got = await servedAt({
        reach: async () => {
          try {
            return await reach(host, port);
          } catch (error) {
            // One place that nobody reaches is no news. A gateway that is gone ends the whole search.
            if (error instanceof ProviderError && /offline|is gone/.test(error.message)) away = error;
            if (error instanceof Refusal || (error instanceof ProviderError && error.status === 400))
              refused = error instanceof ProviderError ? reasonOf(error) : error.message;
            throw error;
          }
        },
        serverName: serverName || host,
        opening: openingFor(port),
        // Through a gateway the way there takes its time as well.
        patience: row.gatewayId ? 12_000 : 4000,
      });
      if (got.state === "silent") return false;
      answered.add(keyOf(place, serverName));
      if (got.state === "found")
        for (const [own, ...above] of got.chains)
          try {
            const seen = readCertificate(own!);
            if (!serverName) usual.add(seen.fingerprint);
            // Whoever does not know a name shows what they show to everybody. That is no other place.
            else if (usual.has(seen.fingerprint)) continue;
            sightings.push({ place, serverName, seen, chain: joined(above) });
          } catch {
            unread++;
          }
      return got.state === "found";
    };
    if (await look("")) for (const name of settings.names) await look(name);
    if (answered.has(keyOf(place))) looked++;
  });
  if (away) throw away;
  return { sightings, answered, looked, problem: (!looked && refused) || unreadable(unread) };
}
const joined = (pems: string[]) => pems.map((pem) => `${pem.trim()}\n`).join("");
const unreadable = (count: number) =>
  count ? `${count} certificates are written in a way that nobody can read.` : undefined;

async function atService(
  services: Services,
  row: SearchRow,
  where: Omit<Settings["kubernetes"], "connection"> | Omit<Settings["server"], "connection">,
): Promise<Catch> {
  const [connection] = await services.system.select().from(connections).where(eq(connections.id, row.connectionId!));
  const service = await serviceOf(services, services.system, connection!);
  const { found, problem } = await service.certificates!(where);
  const sightings: Sighting[] = [];
  let unread = 0;
  for (const { place, pems } of found) {
    const all = pems.flatMap((pem) => {
      try {
        return [readCertificate(pem)];
      } catch {
        unread++;
        return [];
      }
    });
    // Those that only sign others are in every bundle, and nobody has to renew them here. One that a server
    // signed itself often says that it may sign, too. It has the name of the server, or it is alone.
    const own = ({ authority, names, selfSigned }: Seen) =>
      !authority || names.some((name) => ["dns", "ip"].includes(typeOf(name))) || (selfSigned && all.length === 1);
    // The first in `tls.crt` is the one that is served, whatever it is.
    const served = row.kind === "kubernetes" && place.split("/").length === 2;
    const chain = joined((served ? all.slice(1) : all.filter((seen) => !own(seen))).map(({ pem }) => pem));
    for (const seen of served ? all.slice(0, 1) : all.filter(own)) {
      // Old files lie around for ever. Nobody uses them.
      if (row.kind === "server" && seen.until.getTime() < Date.now() - 30 * DAY) continue;
      sightings.push({ place, serverName: "", seen, chain });
    }
  }
  const words = [problem, unreadable(unread)].filter(Boolean).join(" ");
  // When a part could not be looked at, nobody knows what is there now.
  const answered = problem ? new Set(found.map(({ place }) => keyOf(place))) : ("everything" as const);
  return { sightings, answered, looked: found.length, problem: words || undefined };
}

/** What was found becomes certificates of the project. One that is known already only gets a place. */
async function keep(ctx: Context, row: SearchRow, { sightings, answered, looked, problem }: Catch) {
  const { tx, org } = ctx;
  // Two searches that find the same one at the same time would both add it.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`certificates/${row.projectId}`}, 0))`);
  const [now] = await tx.select().from(certificateSearches).where(eq(certificateSearches.id, row.id)).for("update");
  if (!now) return;
  const byPrint = Map.groupBy(sightings, ({ seen }) => seen.fingerprint);
  const prints = [...byPrint.keys()].slice(0, most);
  const known = new Map(
    prints.length
      ? (
          await tx
            .select({
              fingerprint: certificateVersions.fingerprint,
              certificateId: certificateVersions.certificateId,
              version: certificateVersions.version,
            })
            .from(certificateVersions)
            .innerJoin(certificates, eq(certificates.id, certificateVersions.certificateId))
            .where(and(eq(certificates.projectId, row.projectId), inArray(certificateVersions.fingerprint, prints)))
        ).map(({ fingerprint, ...one }) => [fingerprint!, one])
      : [],
  );
  const added: string[] = [];
  const at = new Date();
  for (const print of prints) {
    const all = byPrint.get(print)!;
    let place = known.get(print);
    if (!place) {
      const { seen, chain } = all[0]!;
      const name = seen.names[0] ?? seen.subject.commonName ?? seen.serial;
      const [made] = await tx
        .insert(certificates)
        .values({
          ...{ orgId: org.id, projectId: row.projectId, name, names: seen.names, subject: seen.subject },
          ...{ usages: seen.usages, keyKind: seen.kind ?? seen.keyTitle, hasKey: false, state: "on", via: "found" },
          ...{ ownerKind: "search", ownerId: row.id, ownerName: row.name },
          days: Math.max(1, Math.round((seen.until.getTime() - seen.from.getTime()) / DAY)),
        })
        .returning();
      await addVersion(ctx, made!, { version: 1, seen, chain });
      place = { certificateId: made!.id, version: 1 };
      added.push(name);
    }
    const values = new Map(
      all.map(({ place: where, serverName }) => [
        keyOf(where, serverName),
        { orgId: org.id, searchId: row.id, ...place, place: where, serverName, lastSeenAt: at },
      ]),
    );
    await tx
      .insert(certificatePlaces)
      .values([...values.values()])
      .onConflictDoUpdate({
        target: [
          certificatePlaces.searchId,
          certificatePlaces.place,
          certificatePlaces.serverName,
          certificatePlaces.certificateId,
          certificatePlaces.version,
        ],
        set: { lastSeenAt: at },
      });
  }
  // A place that answered with something else has it no more. One that said nothing keeps it for a month.
  const old = await tx
    .select()
    .from(certificatePlaces)
    .where(and(eq(certificatePlaces.searchId, row.id), sql`${certificatePlaces.lastSeenAt} < ${at}`));
  const gone = old.filter(
    ({ place, serverName, lastSeenAt }) =>
      answered === "everything" ||
      answered.has(keyOf(place, serverName)) ||
      lastSeenAt.getTime() < at.getTime() - 30 * DAY,
  );
  for (let i = 0; i < gone.length; i += 1000)
    await tx.delete(certificatePlaces).where(
      inArray(
        certificatePlaces.id,
        gone.slice(i, i + 1000).map(({ id }) => id),
      ),
    );
  await forgetLost(ctx);
  const over =
    byPrint.size > most ? `Only the first ${most} of ${byPrint.size} are here. Make two searches of it.` : "";
  await tx
    .update(certificateSearches)
    .set({ looked, lastRunAt: at, problem: [over, problem].filter(Boolean).join(" ") || null, ...rested(now) })
    .where(eq(certificateSearches.id, row.id));
  if (added.length)
    ctx.emit("certificates.found", {
      search: { id: row.id, name: row.name },
      names: added.slice(0, 20),
      count: added.length,
    });
  ctx.note({ target: row.name, looked, new: added.length });
}
const rested = ({ everyHours }: SearchRow) => ({
  busyUntil: null,
  nextRunAt: everyHours ? new Date(Date.now() + everyHours * HOUR) : null,
});
/** What was only seen, and is nowhere any more, is nobody's business here. */
export const forgetLost = ({ tx, project }: Pick<Context, "tx" | "project">) =>
  tx
    .delete(certificates)
    .where(
      and(
        eq(certificates.projectId, project.row.id),
        eq(certificates.via, "found"),
        sql`not exists (select from certificate_places p where p.certificate_id = ${certificates}.id)`,
      ),
    );

/** Looks, and writes down what it saw. Looking takes minutes, so it holds no transaction. */
export async function runSearch(services: Services, { id }: { id: string }) {
  const { system } = services;
  const [row] = await system
    .update(certificateSearches)
    .set({ busyUntil: busy })
    .where(and(eq(certificateSearches.id, id), free, lte(certificateSearches.nextRunAt, sql`now()`)))
    .returning();
  if (!row) return;
  const where = { orgId: row.orgId, projectId: row.projectId };
  try {
    const seen =
      row.kind === "network"
        ? await inNetwork(services, row, row.settings as Settings["network"])
        : await atService(services, row, row.settings as Settings["server"]);
    await asSystem(services, where, { ...who, action: "certificateSearches.run" }, (ctx) => keep(ctx, row, seen));
  } catch (error) {
    const known = error instanceof ProviderError || error instanceof Refusal || error instanceof TargetProblem;
    if (!known) services.log.error("A search for certificates failed", { search: id, error });
    const problem = error instanceof TargetProblem ? error.message : reasonOf(error);
    await system
      .update(certificateSearches)
      .set({ problem, lastRunAt: new Date(), ...rested(row) })
      .where(eq(certificateSearches.id, id));
  }
}
export async function dueSearches({ system, jobs }: Services) {
  const rows = await system
    .select({ id: certificateSearches.id })
    .from(certificateSearches)
    .where(
      and(
        isNotNull(certificateSearches.nextRunAt),
        lte(certificateSearches.nextRunAt, sql`now()`),
        free,
        sql`exists (select from projects p where p.id = ${certificateSearches.projectId} and p.deleted_at is null)`,
      ),
    )
    .limit(1000);
  for (const { id } of rows) await jobs.send(system, "certificates.search", { id });
}
