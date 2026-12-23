import { X509Certificate } from "node:crypto";
import {
  belongs,
  issuedBy,
  newPair,
  type Reason,
  readCertificate,
  readRequest,
  type Seen,
  type Subject,
  type Usage,
  writeRequest,
} from "@hirz/certificates";
import {
  type CertificateServiceFacts,
  type CertificateServiceKind,
  certificateServiceFacts,
  certificateServices,
} from "@hirz/contracts";
import { sha256 } from "@hirz/crypto";
import {
  type CertificateRecords,
  certificateAuthorities,
  certificates,
  certificateVersions,
  connections,
  inOrganization,
  type Transaction,
} from "@hirz/db";
import {
  type CertificateOrder,
  type DnsRecord,
  type DnsZones,
  dnsZones,
  type Orders,
  type Progress,
  ProviderError,
  type Reference,
  type RevokeReason,
} from "@hirz/providers";
import { certificateOrders as ordersAt } from "@hirz/providers/services";
import { and, desc, eq, isNull, lt, lte, or, sql } from "drizzle-orm";
import { asSystem } from "../../core/as-system";
import type { Context, Services } from "../../core/context";
import { Refusal } from "../../core/errors";
import { type ConnectionRow, reasonOf, serviceOf } from "../connections";
import { type AuthorityRow, DAY, factsOf } from "./authorities";
import {
  type CertificateRow,
  type CertificateVersion,
  certificatePlace,
  eventOf,
  type Plan,
  useCertificate,
} from "./issue";
import { isVisible, placeInDns } from "./visible";

const who = { id: "certificates", name: "Certificates" };
const MINUTE = 60_000;
/** Nobody waits longer than this for an authority. */
const orderDays = 30;
const patience = 45_000;
/** After so many tries it is more than a moment, and people see it in the list. */
const loud = 3;

/** An authority that is not here: we order there, and the certificate comes later. */
export type Elsewhere = { row: AuthorityRow; above: Seen[]; facts: CertificateServiceFacts };
export const elsewhere = (row: AuthorityRow): Elsewhere => {
  if (row.state === "off")
    throw new Refusal("conflict", `The authority ${row.name} is turned off.`, { authority: row.id });
  return { row, above: [], facts: certificateServiceFacts(row.service!) };
};
export const lastVersion = async (tx: Transaction, certificate: string) => {
  const [last] = await tx
    .select()
    .from(certificateVersions)
    .where(eq(certificateVersions.certificateId, certificate))
    .orderBy(desc(certificateVersions.version))
    .limit(1);
  return last;
};
/** Ordered, and neither here nor given up. */
export const isOpen = (version: Pick<CertificateVersion, "certificate" | "failedAt" | "revokedAt"> | undefined) =>
  !!version && !version.certificate && !version.failedAt && !version.revokedAt;
/** Both in SQL and in the order of the index. */
export const openOnes = and(isNull(certificateVersions.certificate), isNull(certificateVersions.failedAt));
const send = ({ tx, services }: Pick<Context, "tx" | "services">, id: string, version: number) =>
  services.jobs.send(tx, "certificates.order", { id, version });

/** Writes down what is wanted. Nobody is asked before that is stored for good. */
export async function place(
  ctx: Context,
  row: CertificateRow,
  { row: authority, facts }: Elsewhere,
  plan: Plan,
  request: string | undefined,
  kms: { id: string; version: number } | undefined,
) {
  const last = await lastVersion(ctx.tx, row.id);
  const version = (last?.version ?? 0) + 1;
  // One that nobody waits for any more, because its program came with a new request.
  if (isOpen(last)) await cancel(ctx, row.id);
  const pair = request || facts.ownKey ? undefined : await newPair(plan.keyKind);
  const { commonName } = plan.subject;
  // Public authorities want it to be one of the names, and it has room for 64 letters.
  const subject = commonName && (plan.names.includes(commonName) || facts.maxDays > 398) ? { commonName } : {};
  await ctx.tx.insert(certificateVersions).values({
    ...{ certificateId: row.id, orgId: row.orgId, version, authorityId: authority.id, days: plan.days },
    request:
      request ?? (pair ? writeRequest(pair.key, subject as Subject, { names: plan.names, usages: plan.usages }) : null),
    sealed: pair ? (await ctx.project.keys()).seal(pair.key, certificatePlace(row.id, version)) : null,
    kmsVersion: kms?.version ?? null,
    tryAt: sql`now()`,
  });
  const [next] = await ctx.tx
    .update(certificates)
    .set({
      // It is renewed by itself again once this one is here.
      ...{ nextTryAt: null, problem: null, ...(kms && { kmsKeyId: kms.id }) },
      ...(row.version === 0 && { state: "ordering" as const, hasKey: !request }),
    })
    .where(eq(certificates.id, row.id))
    .returning();
  await send(ctx, row.id, version);
  return { certificate: next!, version };
}
/** Somebody has done what the authority waited for. It does not have to be the next minute. */
export async function hurry(ctx: Context, { certificateId, version }: CertificateVersion) {
  const at = and(eq(certificateVersions.certificateId, certificateId), eq(certificateVersions.version, version));
  await ctx.tx.update(certificateVersions).set({ tryAt: sql`now()` }).where(at);
  await send(ctx, certificateId, version);
}
/** What is still on its way is not wanted. When it comes all the same it is revoked at once. */
export const cancel = async (ctx: Context, certificate: string, reason: Reason = "superseded") => {
  const rows = await ctx.tx
    .update(certificateVersions)
    .set({ revokedAt: new Date(), reason, tryAt: sql`now()`, tries: 0 })
    .where(and(eq(certificateVersions.certificateId, certificate), openOnes, isNull(certificateVersions.revokedAt)))
    .returning();
  for (const { version } of rows) await send(ctx, certificate, version);
  return rows;
};
/** The one who signed it is told as well, for as long as it takes. */
export async function revokeThere(ctx: Context, rows: CertificateVersion[]) {
  for (const { certificateId, version } of rows) {
    await ctx.tx
      .update(certificateVersions)
      .set({ tryAt: sql`now()`, tries: 0 })
      .where(and(eq(certificateVersions.certificateId, certificateId), eq(certificateVersions.version, version)));
    await send(ctx, certificateId, version);
  }
}
/** Everybody above it that this authority sent along the last time. */
export async function chainOf(tx: Transaction, authority: string) {
  const [last] = await tx
    .select({ chain: certificateVersions.chain })
    .from(certificateVersions)
    .where(and(eq(certificateVersions.authorityId, authority), sql`${certificateVersions.chain} <> ''`))
    .orderBy(desc(certificateVersions.startsAt))
    .limit(1);
  return last?.chain ?? "";
}

const free = or(isNull(certificateVersions.busyUntil), lt(certificateVersions.busyUntil, sql`now()`));
const isDue = and(lte(certificateVersions.tryAt, sql`now()`), free);
/** Every minute: whatever has something to do, also when the server that began it was killed. */
export async function dueOrders({ system, jobs }: Services) {
  const rows = await system
    .select({ id: certificateVersions.certificateId, version: certificateVersions.version })
    .from(certificateVersions)
    .innerJoin(certificates, eq(certificates.id, certificateVersions.certificateId))
    .where(
      and(isDue, sql`exists (select from projects p where p.id = ${certificates.projectId} and p.deleted_at is null)`),
    )
    .orderBy(certificateVersions.tryAt)
    .limit(1000);
  for (const row of rows) await jobs.send(system, "certificates.order", row);
}

/** One order, as far as it can go now. */
export async function runOrder(services: Services, { id, version }: { id: string; version: number }) {
  const { system } = services;
  const [held] = await system
    .update(certificateVersions)
    .set({ busyUntil: sql`now() + interval '10 minutes'` })
    .where(and(eq(certificateVersions.certificateId, id), eq(certificateVersions.version, version), isDue))
    .returning();
  if (!held) return;
  const [found] = await system
    .select({ row: certificates, authority: certificateAuthorities })
    .from(certificates)
    .innerJoin(certificateAuthorities, eq(certificateAuthorities.id, held.authorityId!))
    .where(eq(certificates.id, id));
  const run = found && new Run(services, held, found.row, found.authority);
  try {
    if (run) await run.work();
    else await system.update(certificateVersions).set({ tryAt: null }).where(eq(certificateVersions.certificateId, id));
  } catch (error) {
    await run!.trouble(error);
  } finally {
    await system
      .update(certificateVersions)
      .set({ busyUntil: null })
      .where(and(eq(certificateVersions.certificateId, id), eq(certificateVersions.version, version)));
  }
}

/** Later and later, and never so late that somebody who fixed it waits for long. */
const later = (tries: number) => new Date(Date.now() + Math.min(MINUTE * 2 ** Math.min(tries, 9), 6 * 60 * MINUTE));
type Values = Partial<Omit<CertificateVersion, "certificateId" | "orgId" | "version" | "tryAt">> & {
  tryAt?: Date | null;
};

class Run {
  #orders?: Orders;
  #zones?: DnsZones;
  /** Something about DNS went wrong. That says nothing about the order. */
  #inDns: unknown;
  constructor(
    readonly services: Services,
    public version: CertificateVersion,
    readonly row: CertificateRow,
    readonly authority: AuthorityRow,
  ) {}
  get at() {
    return and(
      eq(certificateVersions.certificateId, this.row.id),
      eq(certificateVersions.version, this.version.version),
    );
  }
  get title() {
    return certificateServiceFacts(this.authority.service!).title;
  }
  /** Is written at once, and does not wait for the rest. */
  async save(set: Values) {
    const [next] = await this.services.system.update(certificateVersions).set(set).where(this.at).returning();
    this.version = next ?? this.version;
  }
  async connection(id: string) {
    const { services, row } = this;
    return inOrganization(services.app, row.orgId, async (tx) => {
      const [connection] = await tx.select().from(connections).where(eq(connections.id, id));
      return { service: await serviceOf(services, tx, connection!), row: connection as ConnectionRow };
    });
  }
  async orders() {
    if (this.#orders) return this.#orders;
    const { service, connectionId, settings } = this.authority;
    const kind = service as CertificateServiceKind;
    const from = (await this.connection(connectionId!)).service;
    this.#orders = ordersAt(kind, from, certificateServices[kind].settings.parse(settings) as never);
    return this.#orders;
  }
  async zones(id: string) {
    if (this.#zones) return this.#zones;
    const { row, service } = await this.connection(id);
    this.#zones = dnsZones(row.kind as never, service);
    return this.#zones;
  }
  get wish(): CertificateOrder {
    const { row, version } = this;
    return {
      token: sha256(`${row.id}/${version.version}`).slice(0, 32),
      request: version.request ?? undefined,
      names: row.names,
      commonName:
        row.subject.commonName && row.names.includes(row.subject.commonName) ? row.subject.commonName : undefined,
      days: version.days ?? row.days,
      usages: row.usages as Usage[],
      keyKind: row.keyKind,
      since: version.askedAt ?? new Date(),
    };
  }

  async work() {
    if (!this.version.certificate && !this.version.failedAt) {
      if (this.version.revokedAt && !(await this.stillComes())) return this.cleanUp();
      if (!(await this.fetch())) return;
    }
    if (this.version.certificate && this.version.revokedAt) await this.takeBack();
    await this.cleanUp();
  }

  // ---- Until it is here ----

  /** Nobody wants it any more. Whether it comes all the same depends on how far it was. */
  async stillComes() {
    const { askedAt, reference } = this.version;
    const orders = await this.orders();
    if (askedAt && !reference) return true;
    if (askedAt && !(await orders.cancel?.(reference!))) return true;
    await this.save({ failedAt: new Date(), problem: null, tryAt: null });
    return false;
  }
  /** Whether it has come to an end. */
  async fetch() {
    const orders = await this.orders();
    if (this.version.createdAt.getTime() + orderDays * DAY < Date.now()) {
      await this.fail(`${this.title} has not signed it within ${orderDays} days.`);
      return true;
    }
    const until = Date.now() + patience;
    let progress = this.version.reference ? undefined : await this.ask(orders);
    for (let pause = 1000; ; pause = Math.min(pause * 1.5, 8000)) {
      progress ??= await orders.look(this.wish, this.version.reference!, (records) => this.publish(records));
      if (progress.state === "refused") {
        await this.fail(progress.problem);
        return true;
      }
      if (this.version.tries >= loud) await this.tell(null);
      await this.save({ reference: progress.reference, tries: 0, problem: null });
      if (progress.state === "done") {
        await this.arrive(progress);
        return true;
      }
      const { soon, says } = progress;
      if (!soon || Date.now() > until) {
        const age = Date.now() - this.version.askedAt!.getTime();
        const wait = Math.min(Math.max(age / 4, 15_000), 60 * MINUTE);
        await this.save({ problem: says ?? null, tryAt: new Date(Date.now() + wait) });
        return false;
      }
      progress = undefined;
      await Bun.sleep(pause);
    }
  }
  /**
   * Asks for it once. That we are about to is stored first, so after a crash or
   * a lost answer the other side is searched before anything is asked again.
   */
  async ask(orders: Orders): Promise<Progress> {
    if (this.version.askedAt) {
      const found = await orders.find(this.wish);
      if (found) return found;
      if (this.version.revokedAt) return { state: "refused", problem: "Nobody waits for it any more." };
    }
    await this.save({ askedAt: new Date() });
    try {
      return await orders.order(this.wish);
    } catch (error) {
      // It says that it did nothing, so the next try is the first one again.
      if (error instanceof ProviderError && !error.unknown) await this.save({ askedAt: null });
      throw error;
    }
  }
  /** Shows that the names are ours. */
  async publish(list: DnsRecord[]) {
    if (this.version.revokedAt) return false;
    const by = this.authority.dnsConnectionId ?? undefined;
    const now = this.version.records;
    if (JSON.stringify(now?.list) !== JSON.stringify(list) || now?.by !== by) {
      const records: CertificateRecords = { since: new Date().toISOString(), list, by };
      await this.save({ records });
    }
    if (by)
      try {
        const zones = await this.zones(by);
        for (const entry of await this.entries(list)) await zones.put(entry);
      } catch (error) {
        this.#inDns = error;
        throw error;
      }
    const seen = await Promise.all(list.map((record) => isVisible(this.services, record)));
    // Whoever may not ask name servers outside believes the service that has written them.
    const waited = Date.now() - Date.parse(this.version.records!.since) > 5 * MINUTE;
    return seen.every(Boolean) || (!!by && waited);
  }
  /** One name can need several values, for itself and for all names below it. */
  async entries(list: DnsRecord[]) {
    const placed = await Promise.all(
      list.map(async (one) => ({
        ...one,
        name: one.type === "TXT" ? await placeInDns(this.services, one.name) : one.name,
      })),
    );
    return [...Map.groupBy(placed, ({ type, name }) => `${type} ${name}`).values()].map((same) => ({
      name: same[0]!.name,
      type: same[0]!.type,
      values: same.map(({ value }) => value),
    }));
  }

  /** The service signed. Whatever it sent is put in order and looked at before anybody uses it. */
  async arrive({ pems, key }: Extract<Progress, { state: "done" }>) {
    const { services, row, authority, version } = this;
    const all = pems.map((pem) => readCertificate(pem));
    const wanted = version.request && readRequest(version.request).key;
    const own = all.find(({ pem }) =>
      wanted ? new X509Certificate(pem).publicKey.equals(wanted) : !!key && belongs(key, pem),
    );
    if (!own) return this.fail(`${this.title} sent a certificate for another key.`);
    const missing = row.names.filter((name) => !own.names.includes(name));
    if (missing.length)
      return this.fail(`${this.title} has signed, but not for ${missing.slice(0, 3).join(", ")}. Look at its rules.`);
    const chain: Seen[] = [];
    for (let below = own; !below.selfSigned; ) {
      const above = all.find((one) => one !== below && one.authority && issuedBy(below.pem, one.pem));
      if (!above) break;
      chain.push(above);
      below = above;
    }
    await asSystem(services, row, { ...who, action: "certificates.receive" }, async (ctx) => {
      const [now] = await ctx.tx.select().from(certificates).where(eq(certificates.id, row.id)).for("update");
      const [held] = await ctx.tx.select().from(certificateVersions).where(this.at).for("update");
      if (!now || !held || held.certificate) return;
      const sealed = key ? (await ctx.project.keys()).seal(key, certificatePlace(row.id, held.version)) : held.sealed;
      ctx.note({ target: row.name, version: held.version, authority: authority.name });
      await ctx.tx
        .update(certificateVersions)
        .set({ ...factsOf(own), chain: chain.map(({ pem }) => pem).join(""), sealed, problem: null, tries: 0 })
        .where(this.at);
      // Somebody took it back while it was on its way, or a newer one was faster.
      if (held.revokedAt || now.version > held.version) return;
      const next = await useCertificate(ctx, now, own, {
        version: held.version,
        hasKey: !!sealed,
        kms: held.kmsVersion ? now.kmsKeyId : null,
      });
      ctx.emit(now.version === 0 ? "certificate.issued" : "certificate.renewed", eventOf(next));
    });
    await this.save({ tryAt: null });
  }

  // ---- When it does not go well ----

  /** It will not come. A person sees why, and what renews itself begins again later. */
  async fail(problem: string) {
    const { services, row, version } = this;
    await asSystem(services, row, who, async (ctx) => {
      const [now] = await ctx.tx.select().from(certificates).where(eq(certificates.id, row.id)).for("update");
      if (!now) return;
      const [held] = await ctx.tx
        .update(certificateVersions)
        .set({ failedAt: new Date(), problem, tryAt: null })
        .where(this.at)
        .returning();
      if (held!.revokedAt || now.version > version.version) return;
      const failures = now.failures + 1;
      const first = now.version === 0;
      await ctx.tx
        .update(certificates)
        .set({
          ...{ problem, failures, ...(first && { state: "failed" as const }) },
          nextTryAt: !first && (now.hasKey || now.kmsKeyId) && now.renewDays ? nextTry(failures, now.endsAt) : null,
        })
        .where(eq(certificates.id, row.id));
      // Told once, and not again with every try.
      if (first || failures === 1) ctx.emit("certificate.failed", { ...eventOf(now), problem });
    });
    await this.save({ problem });
  }
  async trouble(error: unknown) {
    const { version, services, row } = this;
    const isTheirs = error instanceof ProviderError;
    if (!isTheirs)
      services.log.error("An order for a certificate did not go on. It is tried again", { certificate: row.id, error });
    const problem = isTheirs || error instanceof Refusal ? reasonOf(error) : "Something went wrong on this server.";
    const coming = !version.certificate && !version.failedAt;
    // What was just made is not known everywhere yet.
    const early = isTheirs && error.status === 404 && Date.now() - (version.askedAt?.getTime() ?? 0) < 10 * MINUTE;
    const final = isTheirs && error !== this.#inDns && !(error.mayPass || error.limited || error.denied || early);
    if (coming && final && (error.code === "untold" || !version.askedAt || version.reference))
      return this.fail(problem);
    const tries = version.tries + 1;
    const tryAt = isTheirs && error.wait ? new Date(Date.now() + error.wait * 1000) : later(tries);
    // After its end nobody accepts it anyway.
    const over = !coming && (version.endsAt ? version.endsAt < new Date() : tries > 5);
    await this.save({ tries, problem, tryAt: over ? null : tryAt });
    if (coming && !version.revokedAt && tries === loud) await this.tell(problem);
  }
  /** Shows on the certificate itself what keeps an order from going on. */
  tell(problem: string | null) {
    const { services, row } = this;
    return asSystem(services, row, who, async ({ tx }) => {
      await tx.update(certificates).set({ problem }).where(eq(certificates.id, row.id));
    });
  }

  // ---- What comes after ----

  async takeBack() {
    const { certificate, serial, reference, reason } = this.version;
    const signed = {
      pem: certificate!,
      serial: serial!,
      token: this.wish.token,
      reference: (reference ?? {}) as Reference,
    };
    await (await this.orders()).revoke(
      signed,
      reason === "authorityCompromise" ? "unspecified" : (reason as RevokeReason),
    );
    await this.save({ tryAt: null, tries: 0, problem: null });
  }
  /** The records have shown what they had to. Only those that are looked at again later stay. */
  async cleanUp() {
    const { records } = this.version;
    if (!records) return this.save({ tryAt: null });
    // If this stops here, the next minute goes on with it.
    await this.save({ tryAt: new Date() });
    const ours = records.list.filter(({ keep }) => !keep);
    if (records.by && ours.length)
      try {
        const zones = await this.zones(records.by);
        for (const entry of await this.entries(ours)) await zones.remove(entry);
      } catch (error) {
        this.services.log.warn("Records that are not needed any more could not be removed from DNS", { error });
        const tries = this.version.tries + 1;
        // One more line in DNS harms nobody.
        if (tries < 5) return this.save({ tries, tryAt: later(tries) });
      }
    await this.save({ records: null, tryAt: null, tries: 0 });
  }
}
/** Later and later, and never so late that the time runs out in between. */
export function nextTry(failures: number, endsAt: Date | null) {
  const wait = Math.min(5 * MINUTE * 2 ** Math.min(failures, 7), 6 * 60 * MINUTE);
  const left = endsAt ? Math.max(endsAt.getTime() - Date.now(), 0) / 4 : wait;
  return new Date(Date.now() + Math.max(MINUTE, Math.min(wait, left || wait)));
}
