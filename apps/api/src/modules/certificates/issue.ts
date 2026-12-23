import {
  cleanName,
  type Kind,
  newPair,
  outside,
  type Reason,
  readCertificate,
  readRequest,
  type Seen,
  type Subject,
  typeOf,
  type Usage,
} from "@hirz/certificates";
import type { AnswerInput, contract } from "@hirz/contracts";
import {
  type CertificateSubject,
  certificateAuthorities,
  certificateOrders,
  certificatePlaces,
  certificateProfiles,
  certificateSearches,
  certificates,
  certificateVersions,
  isDuplicate,
  kmsKeys,
  requests,
} from "@hirz/db";
import type { ProjectAction } from "@hirz/permissions";
import { and, asc, desc, eq, gt, isNotNull, isNull, or, sql } from "drizzle-orm";
import { refuse } from "../../core/access";
import type { Context } from "../../core/context";
import { notFound, Refusal } from "../../core/errors";
import { opened } from "../approvals";
import { requestWith } from "../keys/signing";
import {
  DAY,
  factsOf,
  pemsIn,
  placesOf,
  type Ready,
  reading,
  readyAuthority,
  refusedBy,
  writeList,
  wrong,
} from "./authorities";
import { gotten } from "./clients";
import { wakeDeliveries } from "./deliveries/engine";
import { cancel, type Elsewhere, elsewhere, hurry, isOpen, lastVersion, place, revokeThere } from "./orders";

export type ProfileRow = typeof certificateProfiles.$inferSelect;
export type CertificateRow = typeof certificates.$inferSelect;
export type CertificateVersion = typeof certificateVersions.$inferSelect;
/** A certificate counts by the name of its profile, and stands in no environment and no folder. */
export const placeOf = (profile: string | null | undefined) => ({
  environment: "",
  path: "",
  name: profile ?? "",
  tags: [],
});
export const certificatePlace = (certificate: string, version: number) => ({
  use: "certificate",
  certificate,
  version,
});

export type Wish = {
  names: string[];
  commonName?: string | undefined;
  days?: number | undefined;
  keyKind?: Kind | undefined;
  usages?: Usage[] | undefined;
  renewDays?: number | null | undefined;
  request?: string | undefined;
  /** The key for signing here that it is for. `request` was made with it. */
  kms?: { id: string; version: number } | undefined;
  /** Through which door it came. */
  via: string;
};
/** What will be signed, once it fits everything that limits it. */
export type Plan = {
  names: string[];
  subject: CertificateSubject;
  days: number;
  keyKind: Kind;
  usages: Usage[];
  renewDays: number | null;
};
const few = (names: string[]) => names.slice(0, 5).join(", ") + (names.length > 5 ? " …" : "");

/**
 * The one place that decides whether a certificate may be issued. Every door
 * comes through here, so none of them issues what the others refuse.
 */
export function planOf(profile: ProfileRow, authority: Ready | Elsewhere, wish: Wish): Plan {
  const { above } = authority;
  const no = (field: string, problem: string) =>
    new Refusal("invalid_request", problem, {
      profile: profile.name,
      problems: [{ field: `body.${field}`, problem }],
    });
  const request = wish.request ? reading("request", () => readRequest(wish.request!)) : undefined;
  const given = wish.names.map((name) => {
    const clean = cleanName(name);
    if (!clean) throw no("names", `${name.slice(0, 100)} is not a name that a certificate can have.`);
    return clean;
  });
  const names = [...new Set(given.length ? given : (request?.names ?? []))];
  const asked = wish.commonName ?? request?.subject.commonName;
  const host = asked && cleanName(asked);
  // Some programs still write the host only here. A certificate has it among its names too.
  if (!names.length && host && typeOf(host) === "dns" && host.includes(".")) names.push(host);
  const commonName = asked ?? names[0]?.slice(0, 64);
  if (!commonName) throw no("names", "Say for which names the certificate is.");

  const usages = [...new Set(wish.usages ?? (request?.usages.length ? request.usages : []))];
  const wanted = usages.length ? usages : (profile.usages as Usage[]);
  const notFor = wanted.filter((usage) => !profile.usages.includes(usage));
  if (notFor.length)
    throw no(
      "usages",
      `The profile ${profile.name} issues nothing for ${notFor.join(", ")}, only for ${profile.usages.join(", ")}.`,
    );
  if (wanted.includes("server") && !names.some((name) => ["dns", "ip"].includes(typeOf(name))) && usages.length)
    throw no("names", "A server needs a host name or an address in its certificate.");

  const keyKind = request?.kind ?? wish.keyKind ?? (profile.keyKinds[0] as Kind);
  if (!profile.keyKinds.includes(keyKind))
    throw no(
      request ? "request" : "keyKind",
      `The profile ${profile.name} takes no key of the kind ${keyKind}, only ${profile.keyKinds.join(", ")}.`,
    );
  const days = wish.days ?? Math.min(profile.days, profile.maxDays);
  if (days > profile.maxDays)
    throw no("days", `The profile ${profile.name} issues certificates for ${profile.maxDays} days at most.`);

  const stars = names.filter((name) => name.startsWith("*"));
  if (stars.length && !profile.wildcards)
    throw no("names", `The profile ${profile.name} takes no name with a star: ${few(stars)}.`);
  // Programs that look only at the common name have to be stopped by the same limits.
  const free = asked !== undefined && !names.includes(host ?? "");
  const checked = free && host ? [...names, host] : names;
  const limited = profile.permitted.length > 0 || above.some(({ authority }) => authority?.permitted.length);
  if (free && !host && limited)
    throw no("commonName", `${asked} is no name that the limits of the profile ${profile.name} could allow.`);
  const refused = outside(checked, profile);
  if (refused.length) throw no("names", `The profile ${profile.name} issues nothing for ${few(refused)}.`);
  if ("facts" in authority) {
    const { title, names: types, ownKey } = authority.facts;
    const others = names.filter((name) => !types.includes(typeOf(name)));
    if (others.length) throw no("names", `${title} does not sign for names like ${few(others)}.`);
    if (ownKey && request) throw no("request", `${title} makes the private key itself, so it takes no request.`);
    if (free && types.join() === "dns")
      throw no("commonName", `${title} takes only one of the names of the certificate as its common name.`);
  }
  const by = refusedBy(above, checked);
  if (by) throw no("names", `${by.by} may not sign for ${few(by.names)}.`);

  const renewDays = request && !wish.kms ? null : wish.renewDays === undefined ? profile.renewDays : wish.renewDays;
  return { names, subject: { commonName }, days, keyKind, usages: wanted, renewDays };
}

/** When a new one is made. One that lives only for a short time gets it when a third of its life is left. */
export function renewalAt({ from, until }: Pick<Seen, "from" | "until">, renewDays: number | null) {
  if (!renewDays) return null;
  const life = until.getTime() - from.getTime();
  return new Date(until.getTime() - Math.min(renewDays * DAY, life / 3));
}

type Owner = Pick<CertificateRow, "ownerKind" | "ownerId" | "ownerName">;
const ownerOf = ({ actor }: Context): Owner => ({
  ownerKind: actor.principal.kind,
  ownerId: actor.principal.id,
  ownerName: actor.name,
});

export type Made = {
  certificate: CertificateRow;
  /** The one that this is about. From an authority of others it comes later. */
  version: number;
};
/** Signs, or orders it, and writes it down as the next version of a certificate. */
async function sign(
  ctx: Context,
  row: CertificateRow,
  authority: Ready | Elsewhere,
  plan: Plan,
  request: string | undefined,
  kms?: Wish["kms"],
): Promise<Made> {
  if ("facts" in authority) return place(ctx, row, authority, plan, request, kms);
  const version = ((await lastVersion(ctx.tx, row.id))?.version ?? 0) + 1;
  const { keyVersion } = authority.version;
  const [signer, pair] = await Promise.all([authority.open(), request ? undefined : newPair(plan.keyKind)]);
  const certificate = signer.sign({
    name: plan.subject as Subject,
    names: plan.names,
    for: plan.usages,
    key: pair?.publicKey ?? readRequest(request!).key,
    days: plan.days,
    places: placesOf(ctx.services, authority.row.id, keyVersion),
  });
  const added = {
    version,
    seen: readCertificate(certificate),
    chain: authority.version.certificate + authority.version.chain,
    key: pair?.key,
    kms,
    authority: { id: authority.row.id, keyVersion },
  };
  return { certificate: await addVersion(ctx, row, added), version };
}
/** The key that takes the messages for an authority. It signs answers and opens questions, and no certificate comes from it. */
export async function newReceiver(authority: Ready, name: string) {
  const [signer, pair] = await Promise.all([authority.open(), newPair("rsa-2048")]);
  return { key: pair.key, certificate: signer.signReceiver({ name, key: pair.publicKey, days: 398 }) };
}
type Added = {
  version: number;
  seen: Seen;
  chain: string;
  key?: string | undefined;
  kms?: Wish["kms"];
  authority?: { id: string; keyVersion: number | null } | undefined;
};
export async function addVersion(ctx: Context, row: CertificateRow, added: Added): Promise<CertificateRow> {
  const { version, seen, chain, key, kms, authority } = added;
  const facts = {
    ...factsOf(seen),
    chain,
    sealed: key ? (await ctx.project.keys()).seal(key, certificatePlace(row.id, version)) : null,
    authorityId: authority?.id ?? null,
    keyVersion: authority?.keyVersion ?? null,
    kmsVersion: kms?.version ?? null,
  };
  await ctx.tx.insert(certificateVersions).values({ certificateId: row.id, orgId: row.orgId, version, ...facts });
  return useCertificate(ctx, row, seen, { version, hasKey: !!key, kms: kms?.id ?? null });
}
/** The one that counts from now on. */
export async function useCertificate(
  ctx: Pick<Context, "tx" | "services">,
  row: CertificateRow,
  seen: Seen,
  { version, hasKey, kms }: { version: number; hasKey: boolean; kms: string | null },
): Promise<CertificateRow> {
  const [next] = await ctx.tx
    .update(certificates)
    .set({
      version,
      state: "on",
      hasKey,
      kmsKeyId: kms,
      problem: null,
      failures: 0,
      toldDays: null,
      startsAt: seen.from,
      endsAt: seen.until,
      nextTryAt: hasKey || kms ? renewalAt(seen, row.renewDays) : null,
    })
    .where(eq(certificates.id, row.id))
    .returning();
  await wakeDeliveries(ctx, row.id);
  return next!;
}
export const eventOf = (row: CertificateRow) => ({
  id: row.id,
  name: row.name,
  names: row.names,
  version: row.version,
  endsAt: row.endsAt?.toISOString() ?? null,
});

export async function profileOf(ctx: Pick<Context, "tx" | "project">, name: string): Promise<ProfileRow> {
  const [row] = await ctx.tx
    .select()
    .from(certificateProfiles)
    .where(
      and(
        eq(certificateProfiles.projectId, ctx.project.row.id),
        sql`(${certificateProfiles.id}::text = ${name} or ${certificateProfiles.name} = ${name})`,
      ),
    )
    .orderBy(desc(sql`${certificateProfiles.id}::text = ${name}`))
    .limit(1);
  if (!row) throw notFound("The profile");
  return row;
}
/** The one that was named, or the only one that this caller may use. */
export async function chosenProfile(ctx: Context, name: string | undefined): Promise<ProfileRow> {
  if (name !== undefined) {
    const row = await profileOf(ctx, name);
    ctx.project.need("certificates.issue", placeOf(row.name));
    return row;
  }
  const all = await ctx.tx
    .select()
    .from(certificateProfiles)
    .where(eq(certificateProfiles.projectId, ctx.project.row.id));
  const mine = all.filter((row) => ctx.project.can("certificates.issue", placeOf(row.name)));
  if (mine.length === 1) return mine[0]!;
  throw all.length
    ? wrong("profile", `Say which profile: ${few(all.map(({ name }) => name))}.`)
    : new Refusal("not_found", "This project has no profile for certificates yet. Make an authority first.");
}

/** Issues at once, or asks those who have to say yes first. */
export async function issue(
  ctx: Context,
  profile: ProfileRow,
  wish: Wish,
  { reason = "", approved = false, order }: { reason?: string; approved?: boolean; order?: string | undefined } = {},
) {
  const authority = await authorityFor(ctx, profile);
  const plan = planOf(profile, authority, wish);
  ctx.note({ target: plan.names[0] ?? plan.subject.commonName, profile: profile.name, names: plan.names });
  if (profile.steps.length && !approved) return { request: await ask(ctx, profile, plan, wish, reason, order) };
  const [row] = await ctx.tx
    .insert(certificates)
    .values({
      orgId: ctx.org.id,
      projectId: ctx.project.row.id,
      name: plan.names[0] ?? plan.subject.commonName!,
      names: plan.names,
      subject: plan.subject,
      usages: plan.usages,
      profileId: profile.id,
      authorityId: profile.authorityId,
      via: wish.via,
      ...ownerOf(ctx),
      keyKind: plan.keyKind,
      hasKey: !wish.request,
      days: plan.days,
      renewDays: plan.renewDays,
      state: "ordering",
    })
    .returning();
  const made = await sign(ctx, row!, authority, plan, wish.request, wish.kms);
  ctx.note({ id: row!.id });
  if (made.certificate.version) ctx.emit("certificate.issued", eventOf(made.certificate));
  return made;
}
export async function authorityFor(ctx: Context, profile: ProfileRow): Promise<Ready | Elsewhere> {
  const [row] = await ctx.tx
    .select()
    .from(certificateAuthorities)
    .where(eq(certificateAuthorities.id, profile.authorityId));
  return row!.kind === "service" ? elsewhere(row!) : readyAuthority(ctx, row!);
}
/** For work that needs an authority whose key is here. */
export async function authorityHere(ctx: Context, profile: ProfileRow): Promise<Ready> {
  const authority = await authorityFor(ctx, profile);
  if (!("facts" in authority)) return authority;
  throw new Refusal("conflict", `This needs an authority whose key is here, and ${authority.row.name} is not.`);
}

/** The same certificate again. What the profile does not allow any more is refused now, too. */
export async function renew(
  ctx: Context,
  row: CertificateRow,
  more: { request?: string | undefined; days?: number | undefined } = {},
): Promise<Made> {
  const last = await lastVersion(ctx.tx, row.id);
  if (isOpen(last) && !more.request) {
    await hurry(ctx, last!);
    return { certificate: row, version: last!.version };
  }
  const [profile] = row.profileId
    ? await ctx.tx.select().from(certificateProfiles).where(eq(certificateProfiles.id, row.profileId))
    : [];
  if (!profile)
    throw new Refusal(
      "conflict",
      "The profile of this certificate is gone, so nobody knows what it may have. Issue a new one.",
    );
  // A key for signing that got a new version gets the certificate for that one.
  const own = row.kmsKeyId && !more.request ? await requestWith(ctx, row.kmsKeyId, row.subject, row.names) : undefined;
  // What did not go well the last time is tried again with the same request.
  const again = last?.failedAt && !last.sealed && !row.kmsKeyId ? (last.request ?? undefined) : undefined;
  const request = more.request ?? own?.request ?? again;
  if (!row.hasKey && !request)
    throw wrong(
      "request",
      "The private key of this certificate is not here. Send a new request that was made with it.",
    );
  const authority = await authorityFor(ctx, profile);
  const plan = planOf(profile, authority, {
    names: row.names,
    commonName: row.subject.commonName,
    days: more.days ?? Math.min(row.days, profile.maxDays),
    keyKind: row.keyKind as Kind,
    usages: row.usages as Usage[],
    renewDays: row.renewDays,
    request,
    kms: own && { id: row.kmsKeyId!, version: own.version },
    via: row.via,
  });
  const next = await sign(ctx, row, authority, plan, request, own && { id: row.kmsKeyId!, version: own.version });
  ctx.note({ target: row.name, version: next.version });
  if (next.certificate.version === next.version) ctx.emit("certificate.renewed", eventOf(next.certificate));
  return next;
}

/** Nobody accepts these versions any more. The list says so before the answer goes out. */
export async function revoke(ctx: Context, row: CertificateRow, reason: Reason, version?: number) {
  const all = version === undefined;
  const cancelled = all ? await cancel(ctx, row.id, reason) : [];
  const rows = await ctx.tx
    .update(certificateVersions)
    .set({ revokedAt: new Date(), reason })
    .where(
      and(
        eq(certificateVersions.certificateId, row.id),
        isNull(certificateVersions.revokedAt),
        isNotNull(certificateVersions.authorityId),
        gt(certificateVersions.endsAt, new Date()),
        version === undefined ? undefined : eq(certificateVersions.version, version),
      ),
    )
    .returning();
  if (!rows.length && !cancelled.length)
    throw new Refusal(
      "conflict",
      row.authorityId
        ? "There is no version of this certificate that is still good."
        : "This certificate is not from an authority here. Only the one who signed it can take it back.",
    );
  await revokeThere(
    ctx,
    rows.filter(({ keyVersion }) => keyVersion === null),
  );
  const here = rows.filter(({ keyVersion }) => keyVersion !== null);
  const signers = new Map(here.map((one) => [`${one.authorityId}/${one.keyVersion}`, one]));
  for (const { authorityId, keyVersion } of signers.values()) await writeList(ctx, authorityId!, keyVersion!);
  const current = row.version ? rows.some((one) => one.version === row.version) : cancelled.length > 0;
  const [next] = current
    ? await ctx.tx
        .update(certificates)
        .set({ state: "revoked", nextTryAt: null, problem: null })
        .where(eq(certificates.id, row.id))
        .returning()
    : [row];
  if (current) await wakeDeliveries(ctx, row.id);
  ctx.note({ target: row.name, versions: [...rows, ...cancelled].map((one) => one.version), reason });
  ctx.emit("certificate.revoked", { ...eventOf(next!), reason });
  return next!;
}

// ---- What needs a yes first ----

type Stored = { profile: string; wish: Wish; order?: string | undefined };
async function ask(ctx: Context, profile: ProfileRow, plan: Plan, wish: Wish, reason: string, order?: string) {
  const { kind, id: requester } = ctx.actor.principal;
  const certificate = {
    profile: profile.name,
    names: plan.names,
    commonName: plan.subject.commonName ?? null,
    days: plan.days,
    usages: plan.usages,
  };
  // A program that asks again every minute is one question.
  const [same] = await ctx.tx
    .select({ id: requests.id })
    .from(requests)
    .where(
      and(
        eq(requests.projectId, ctx.project.row.id),
        eq(requests.kind, "certificate"),
        eq(requests.status, "open"),
        eq(requests.requesterKind, kind),
        eq(requests.requesterId, requester),
        gt(requests.expiresAt, new Date()),
        sql`${requests.summary}->'certificate' = ${JSON.stringify(certificate)}::jsonb`,
      ),
    )
    .limit(1);
  const id = same?.id ?? Bun.randomUUIDv7();
  const stored: Stored = { profile: profile.id, wish, order };
  const content = (await ctx.project.keys()).seal(JSON.stringify(stored), { request: id });
  if (same) {
    // Whoever says yes says it to these names. The key that comes with them is the one that was sent last.
    await ctx.tx.update(requests).set({ content }).where(eq(requests.id, id));
    return id;
  }
  await ctx.tx.insert(requests).values({
    id,
    orgId: ctx.org.id,
    projectId: ctx.project.row.id,
    kind: "certificate",
    steps: profile.steps,
    requesterKind: kind,
    requesterId: requester,
    requesterName: ctx.actor.name,
    reason,
    content,
    summary: { environment: "", certificate },
    expiresAt: new Date(Date.now() + 7 * DAY),
  });
  await opened(ctx, id);
  ctx.note({ request: id });
  return id;
}
/** Everybody said yes. `ctx` is the one who asked, and everything is looked at again. */
export async function issueApproved(
  ctx: Context,
  content: Stored,
  need: (action: ProjectAction, name: string) => void,
) {
  const profile = await profileOf(ctx, content.profile);
  need("certificates.issue", profile.name);
  const made = await issue(ctx, profile, content.wish, { approved: true });
  if ("request" in made) return;
  if (content.order)
    await ctx.tx.update(certificateOrders).set(gotten(made)).where(eq(certificateOrders.id, content.order));
}
export type StoredCertificate = Stored;

// ---- How it is shown ----

const third = sql`least(interval '30 days', (${certificates.endsAt} - ${certificates.startsAt}) / 3)`;
/** In SQL, so a list can be asked for one state. */
export const stateOf = sql<State>`case
  when ${certificates.state} = 'revoked' then 'revoked'
  when ${certificates.version} = 0 then ${certificates.state}
  when ${certificates.endsAt} <= now() then 'ended'
  when ${certificates.endsAt} - ${third} <= now() then 'ending'
  else 'good' end`;
type State = AnswerInput<typeof contract.certificates.list>["items"][number]["state"];
export type Shown = {
  row: CertificateRow;
  state: State;
  profile: { id: string; name: string } | null;
  authority: { id: string; name: string } | null;
  key: { id: string; name: string } | null;
};
export const shownFields = {
  row: certificates,
  state: stateOf,
  profile: { id: certificateProfiles.id, name: certificateProfiles.name },
  authority: { id: certificateAuthorities.id, name: certificateAuthorities.name },
  key: { id: kmsKeys.id, name: kmsKeys.name },
};
export const shown = (ctx: Pick<Context, "tx">) =>
  ctx.tx
    .select(shownFields)
    .from(certificates)
    .leftJoin(certificateProfiles, eq(certificateProfiles.id, certificates.profileId))
    .leftJoin(certificateAuthorities, eq(certificateAuthorities.id, certificates.authorityId))
    .leftJoin(kmsKeys, eq(kmsKeys.id, certificates.kmsKeyId))
    .$dynamic();
export const summaryOf = ({
  row,
  state,
  profile,
  authority,
  key,
}: Shown): AnswerInput<typeof contract.certificates.list>["items"][number] => ({
  id: row.id,
  name: row.name,
  names: row.names,
  state,
  profile,
  authority,
  via: row.via,
  owner: { kind: row.ownerKind, name: row.ownerName },
  keyKind: row.keyKind,
  hasKey: row.hasKey,
  key,
  usages: row.usages as Usage[],
  renewDays: row.renewDays,
  version: row.version,
  startsAt: row.startsAt?.toISOString() ?? null,
  endsAt: row.endsAt?.toISOString() ?? null,
  nextTryAt: row.nextTryAt?.toISOString() ?? null,
  problem: row.problem,
  createdAt: row.createdAt.toISOString(),
});
export async function detailsOf(
  ctx: Pick<Context, "tx">,
  id: string,
): Promise<AnswerInput<typeof contract.certificates.get>> {
  const [one] = await shown(ctx).where(eq(certificates.id, id));
  const versions = await ctx.tx
    .select()
    .from(certificateVersions)
    .where(eq(certificateVersions.certificateId, id))
    .orderBy(desc(certificateVersions.version))
    .limit(100);
  const places = await ctx.tx
    .select({
      row: certificatePlaces,
      search: { id: certificateSearches.id, name: certificateSearches.name, kind: certificateSearches.kind },
    })
    .from(certificatePlaces)
    .innerJoin(certificateSearches, eq(certificateSearches.id, certificatePlaces.searchId))
    .where(eq(certificatePlaces.certificateId, id))
    .orderBy(asc(certificatePlaces.version), asc(certificatePlaces.place))
    .limit(200);
  return {
    ...summaryOf(one!),
    subject: one!.row.subject,
    places: places.map(({ row, search }) => ({
      place: row.place,
      serverName: row.serverName || null,
      search,
      version: row.version,
      firstSeenAt: row.firstSeenAt.toISOString(),
      lastSeenAt: row.lastSeenAt.toISOString(),
    })),
    versions: versions.map((version) => ({
      version: version.version,
      state: version.revokedAt
        ? ("revoked" as const)
        : version.failedAt
          ? ("failed" as const)
          : !version.certificate
            ? ("ordering" as const)
            : version.endsAt! <= new Date()
              ? ("ended" as const)
              : ("on" as const),
      records: isOpen(version) && !version.records?.by ? (version.records?.list ?? []) : [],
      problem: version.problem,
      certificate: version.certificate,
      chain: version.chain,
      serial: version.serial,
      fingerprint: version.fingerprint,
      startsAt: version.startsAt?.toISOString() ?? null,
      endsAt: version.endsAt?.toISOString() ?? null,
      revokedAt: version.revokedAt?.toISOString() ?? null,
      reason: version.reason,
      createdAt: version.createdAt.toISOString(),
    })),
  };
}
/** A certificate that this caller may do this with. Somebody who may not even see it learns nothing. */
export async function certificateOf(ctx: Context, name: string, action: ProjectAction, lock = false) {
  if (lock)
    await ctx.tx.execute(
      sql`select from certificates where project_id = ${ctx.project.row.id} and id::text = ${name} for update`,
    );
  const [found] = await shown(ctx).where(
    and(eq(certificates.projectId, ctx.project.row.id), or(sql`${certificates.id}::text = ${name}`)),
  );
  const place = placeOf(found?.profile?.name);
  if (!found || !(ctx.project.can("certificates.read", place) || ctx.project.can(action, place)))
    throw notFound("The certificate");
  ctx.project.can(action, place) || refuse(action, { name: found.profile?.name ?? "" });
  ctx.note({ target: found.row.name });
  return found;
}
/** Those between the certificate and the root, and the root apart: a server sends the first and nobody needs the second from it. */
export function chainParts(chain: string) {
  const all = pemsIn(chain);
  const root = all.find((pem) => readCertificate(pem).selfSigned);
  return { chain: all.filter((pem) => pem !== root).join(""), root: root ?? null };
}
export const taken = (what: string, name: string) => (error: unknown) => {
  if (isDuplicate(error)) throw new Refusal("already_exists", `There is ${what} with the name ${name} already.`);
  throw error;
};
