import {
  belongs,
  certificatesIn,
  cleanLimit,
  cleanName,
  issuedBy,
  type Kind,
  type Limits,
  narrower,
  pfxOf,
  type Reason,
  type Seen,
} from "@hirz/certificates";
import {
  type AnswerInput,
  type CertificateServiceKind,
  type ConnectionKind,
  certificateServiceFacts,
  certificateServices,
  contract,
  dnsConnections,
} from "@hirz/contracts";
import {
  authorityVersions,
  certificateAuthorities,
  certificateProfiles,
  certificates,
  certificateVersions,
  connections,
} from "@hirz/db";
import { certificateChoices } from "@hirz/providers/services";
import { and, asc, desc, eq, exists, gt, ilike, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import type { Context } from "../../core/context";
import { done, notFound, Refusal } from "../../core/errors";
import { readSettingsOf } from "../../core/hidden";
import type { Api } from "../../core/server";
import { checkSteps } from "../approvals";
import { connectionFor, patient, serviceOf, toRefusal } from "../connections";
import { keyFor, keyNamed, placeOf as keyPlace, requestWith } from "../keys/signing";
import { acmeRoutes } from "./acme";
import {
  type AuthorityRow,
  addAuthorityVersion,
  authorityOf,
  authorityPlace,
  certifyAuthority,
  factsOf,
  familyOf,
  goodOnes,
  placesOf,
  reading,
  readyAuthority,
  useVersion,
  writeList,
  wrong,
} from "./authorities";
import { clientRoutes } from "./clients";
import { deliveryRoutes } from "./deliveries";
import { estRoutes } from "./doors/est";
import { scepRoutes } from "./doors/scep";
import { windowsRoutes } from "./doors/windows";
import {
  addVersion,
  certificateOf,
  certificatePlace,
  chainParts,
  chosenProfile,
  detailsOf,
  issue,
  type ProfileRow,
  placeOf,
  profileOf,
  renew,
  renewalAt,
  revoke,
  shown,
  stateOf,
  summaryOf,
  taken,
} from "./issue";
import { publicRoutes } from "./public";
import { searchRoutes } from "./search";

type ShownAuthority = AnswerInput<typeof contract.authorities.list>["items"][number];
type ShownProfile = AnswerInput<typeof contract.certificateProfiles.create>;
const cleanLimits = (field: string, limits: string[]) => [
  ...new Set(
    limits.map((limit) => {
      const clean = cleanLimit(limit);
      if (!clean) throw wrong(field, `${limit} is not a host name, a range of addresses or @ with a host name.`);
      return clean;
    }),
  ),
];
/** A file with a certificate and everybody above it, each signed by the next one. */
function readChain(field: string, text: string): { own: Seen; chain: Seen[] } {
  const [own, ...chain] = reading(field, () => certificatesIn(text));
  if (!own) throw wrong(field, "There is no certificate in this text.");
  let below = own;
  for (const above of chain) {
    if (!above.authority || !issuedBy(below.pem, above.pem))
      throw wrong(field, `${above.subject.commonName ?? "One of them"} did not sign the certificate before it.`);
    below = above;
  }
  return { own, chain };
}
const joined = (chain: Seen[]) => chain.map(({ pem }) => pem).join("");

export function certificatesModule(api: Api) {
  publicRoutes(api);
  clientRoutes(api);
  acmeRoutes(api);
  estRoutes(api);
  scepRoutes(api);
  windowsRoutes(api);
  searchRoutes(api);
  deliveryRoutes(api);

  const connectionNames = async (ctx: Context) =>
    new Map(
      (await ctx.tx.select({ id: connections.id, name: connections.name }).from(connections)).map((c) => [c.id, c]),
    );
  const showAuthorities = async (ctx: Context, only?: SQL): Promise<ShownAuthority[]> => {
    const own = eq(certificateAuthorities.projectId, ctx.project.row.id);
    const rows = await ctx.tx
      .select({ row: certificateAuthorities, version: authorityVersions })
      .from(certificateAuthorities)
      .leftJoin(
        authorityVersions,
        and(
          eq(authorityVersions.authorityId, certificateAuthorities.id),
          eq(authorityVersions.version, certificateAuthorities.version),
        ),
      )
      .where(and(own, only))
      .orderBy(asc(certificateAuthorities.id));
    const names = new Map(
      (
        await ctx.tx
          .select({ id: certificateAuthorities.id, name: certificateAuthorities.name })
          .from(certificateAuthorities)
          .where(own)
      ).map((one) => [one.id, one.name]),
    );
    const counts = await ctx.tx
      .select({ id: certificateVersions.authorityId, n: sql<number>`count(*)::int` })
      .from(certificateVersions)
      .where(and(isNull(certificateVersions.revokedAt), gt(certificateVersions.endsAt, new Date())))
      .groupBy(certificateVersions.authorityId);
    const over = rows.some(({ row }) => row.kind === "service") ? await connectionNames(ctx) : undefined;
    return rows.map(({ row, version }) => ({
      id: row.id,
      name: row.name,
      kind: row.kind,
      parent: row.parentId ? { id: row.parentId, name: names.get(row.parentId)! } : null,
      state: row.state === "off" ? "off" : row.version === 0 && row.kind !== "service" ? "waiting" : "on",
      subject: row.subject,
      keyKind: row.keyKind as Kind,
      days: row.days,
      pathLength: row.pathLength,
      permitted: row.permitted,
      excluded: row.excluded,
      version: row.version,
      endsAt: version?.endsAt?.toISOString() ?? null,
      nextRenewalAt: row.nextRenewalAt?.toISOString() ?? null,
      service:
        row.kind === "service"
          ? {
              kind: row.service as CertificateServiceKind,
              connection: over!.get(row.connectionId!)!,
              settings: row.settings,
              dns: over!.get(row.dnsConnectionId ?? "") ?? null,
            }
          : null,
      problem: row.problem,
      certificates: counts.find((one) => one.id === row.id)?.n ?? 0,
      createdAt: row.createdAt.toISOString(),
    }));
  };
  const oneAuthority = async (ctx: Context, id: string) =>
    (await showAuthorities(ctx, eq(certificateAuthorities.id, id)))[0]!;
  const fullAuthority = async (ctx: Context, id: string): Promise<AnswerInput<typeof contract.authorities.get>> => {
    const versions = await ctx.tx
      .select()
      .from(authorityVersions)
      .where(eq(authorityVersions.authorityId, id))
      .orderBy(desc(authorityVersions.version));
    return {
      ...(await oneAuthority(ctx, id)),
      versions: versions.map((one) => ({
        version: one.version,
        state: one.revokedAt ? "revoked" : !one.certificate ? "waiting" : one.endsAt! <= new Date() ? "ended" : "on",
        request: one.request,
        certificate: one.certificate,
        chain: one.chain,
        serial: one.serial,
        fingerprint: one.fingerprint,
        startsAt: one.startsAt?.toISOString() ?? null,
        endsAt: one.endsAt?.toISOString() ?? null,
        revokedAt: one.revokedAt?.toISOString() ?? null,
        reason: one.reason,
        revocations: one.certificate ? placesOf(ctx.services, id, one.keyVersion).revoked : null,
        createdAt: one.createdAt.toISOString(),
      })),
    };
  };
  type NewAuthority = Pick<AuthorityRow, "name" | "kind" | "keyKind" | "days" | "pathLength" | "subject"> &
    Limits &
    Partial<Pick<AuthorityRow, "parentId" | "service" | "connectionId" | "settings" | "dnsConnectionId">>;
  const insertAuthority = async (ctx: Context, values: NewAuthority) => {
    const [row] = await ctx.tx
      .insert(certificateAuthorities)
      .values({ orgId: ctx.org.id, projectId: ctx.project.row.id, ...values })
      .returning()
      .catch(taken("an authority", values.name));
    ctx.note({ target: values.name, kind: values.kind });
    return row!;
  };
  /** Whether an authority of others can be asked like this. */
  const readService = async (
    ctx: Context,
    kind: CertificateServiceKind,
    wish: { connection: string; settings: Record<string, unknown>; dns: string | null },
  ) => {
    const facts = certificateServiceFacts(kind);
    const connection = await connectionFor(ctx, wish.connection);
    if (!facts.connection.includes(connection.kind as ConnectionKind))
      throw wrong("connection", `${facts.title} needs a connection of the kind ${facts.connection.join(" or ")}.`);
    const dns = wish.dns === null ? null : await connectionFor(ctx, wish.dns);
    if (dns && !facts.dns) throw wrong("dns", `${facts.title} does not look into DNS.`);
    if (dns && !dnsConnections.some((one) => one === dns.kind))
      throw wrong("dns", `Records can be written over connections of the kinds ${dnsConnections.join(", ")}.`);
    return {
      connectionId: connection.id,
      settings: readSettingsOf(certificateServices[kind].settings, wish.settings) as Record<string, unknown>,
      dnsConnectionId: dns?.id ?? null,
    };
  };
  const makeAuthority = async (ctx: Context, values: NewAuthority) =>
    certifyAuthority(ctx, await insertAuthority(ctx, values), { newKey: true });

  api.group("authorities", contract.authorities, {
    list: async (ctx) => ({ items: await showAuthorities(ctx) }),
    get: async (ctx, { params }) => fullAuthority(ctx, (await authorityOf(ctx, params.authority)).id),
    start: async (ctx, { body: { name, permitted: wanted } }) => {
      const permitted = cleanLimits("permitted", wanted);
      const own = { keyKind: "ecdsa-p384", subject: {}, permitted, excluded: [] };
      const root = await makeAuthority(ctx, { ...own, name: `${name} root`, kind: "root", days: 3650, pathLength: 1 });
      const authority = await makeAuthority(ctx, {
        ...own,
        name: `${name} authority`,
        kind: "intermediate",
        days: 1095,
        pathLength: 0,
        parentId: root.id,
      });
      const defaults = contract.certificateProfiles.create.body!.parse({ name: "default", authority: authority.id });
      return {
        root: await oneAuthority(ctx, root.id),
        authority: await oneAuthority(ctx, authority.id),
        profile: showProfile(await addProfile(ctx, authority, defaults), authority),
      };
    },
    connect: async (ctx, { body: { name, service: kind, profile: rule, ...wish } }) => {
      const facts = certificateServiceFacts(kind);
      const authority = await insertAuthority(ctx, {
        ...{ name, kind: "service", service: kind, subject: {}, permitted: [], excluded: [] },
        ...{ keyKind: facts.keyKinds[0]!, days: facts.maxDays, pathLength: null },
        ...(await readService(ctx, kind, wish)),
      });
      ctx.note({ service: kind, connection: wish.connection });
      const profile =
        rule === null
          ? undefined
          : await addProfile(
              ctx,
              authority,
              contract.certificateProfiles.create.body!.parse({
                ...{ name: rule ?? (await freeProfile(ctx, kind)), authority: authority.id },
                ...{
                  keyKinds: facts.keyKinds,
                  usages: facts.usages.filter((one) => ["server", "client"].includes(one)),
                },
                ...{ days: Math.min(90, facts.maxDays), maxDays: facts.maxDays, wildcards: facts.wildcards },
              }),
            );
      return {
        authority: await oneAuthority(ctx, authority.id),
        profile: profile ? showProfile(profile, authority) : null,
      };
    },
    choices: async (ctx, { params, body: { kind, field, settings } }) => {
      const connection = await connectionFor(ctx, params.connection);
      if (!certificateServiceFacts(kind).connection.includes(connection.kind as ConnectionKind)) return { items: [] };
      await patient(ctx.tx);
      const from = await serviceOf(ctx.services, ctx.tx, connection).catch(toRefusal);
      return { items: await certificateChoices(kind, from, field, settings).catch(toRefusal) };
    },
    create: async (ctx, { body }) => {
      const permitted = cleanLimits("permitted", body.permitted);
      const excluded = cleanLimits("excluded", body.excluded);
      let pathLength = body.pathLength === undefined ? (body.kind === "root" ? 1 : 0) : body.pathLength;
      let parentId: string | undefined;
      if (body.kind === "intermediate") {
        if (!body.parent) throw wrong("parent", "Say which authority signs it.");
        const parent = await readyAuthority(ctx, await authorityOf(ctx, body.parent));
        parentId = parent.row.id;
        const lengths = parent.above.map(({ authority }, at) => (authority?.pathLength ?? 100) - at);
        const most = Math.min(...lengths) - 1;
        if (most < 0) throw wrong("parent", `${parent.row.name} may only sign certificates, and no authorities.`);
        if (body.pathLength === undefined) pathLength = 0;
        else if ((pathLength ?? 100) > most)
          throw wrong("pathLength", `${parent.row.name} allows ${most} at most below it.`);
        const against = parent.above.find(
          ({ authority }) => permitted.length && authority && !narrower({ permitted, excluded }, authority),
        );
        if (against)
          throw wrong(
            "permitted",
            `${against.subject.commonName} may not sign for all of this, so nobody below it may.`,
          );
      } else if (body.parent) throw wrong("parent", "Only an intermediate authority has another one above it here.");
      const row = await makeAuthority(ctx, {
        name: body.name,
        kind: body.kind,
        keyKind: body.keyKind,
        days: body.days ?? (body.kind === "root" ? 3650 : 1095),
        pathLength,
        permitted,
        excluded,
        subject: body.subject,
        ...(parentId && { parentId }),
      });
      return fullAuthority(ctx, row.id);
    },
    import: async (ctx, { body }) => {
      const { own, chain } = readChain("certificate", body.certificate);
      if (!own.authority) throw wrong("certificate", "This certificate may not sign others.");
      if (!own.kind) throw wrong("certificate", `An authority cannot have a key of this kind: ${own.keyTitle}.`);
      if (!belongs(body.key, own.pem)) throw wrong("key", "This key does not belong to the certificate.");
      if (own.until <= new Date()) throw wrong("certificate", "This certificate has ended.");
      const row = await insertAuthority(ctx, {
        name: body.name,
        kind: own.selfSigned ? "root" : "outside",
        keyKind: own.kind,
        days: Math.max(1, Math.round((own.until.getTime() - own.from.getTime()) / 86_400_000)),
        pathLength: own.authority.pathLength,
        permitted: own.authority.permitted,
        excluded: own.authority.excluded,
        subject: own.subject,
      });
      await addAuthorityVersion(ctx, row, {
        key: body.key,
        keyVersion: 1,
        certificate: own.pem,
        chain: joined(chain),
      });
      return fullAuthority(ctx, row.id);
    },
    install: async (ctx, { params, body }) => {
      const row = await authorityOf(ctx, params.authority, true);
      ctx.note({ target: row.name });
      const { own, chain } = readChain("certificate", body.certificate);
      const waiting = await ctx.tx
        .select()
        .from(authorityVersions)
        .where(and(eq(authorityVersions.authorityId, row.id), isNull(authorityVersions.certificate)))
        .orderBy(desc(authorityVersions.version));
      const keys = await ctx.project.keys();
      const version = waiting.find((one) =>
        belongs(keys.open(one.sealed, authorityPlace(row.id, one.keyVersion)).toString("utf8"), own.pem),
      );
      if (!version) throw wrong("certificate", "This certificate is not for a request of this authority.");
      if (!own.authority) throw wrong("certificate", "This certificate may not sign others.");
      if (own.until <= new Date()) throw wrong("certificate", "This certificate has ended.");
      await ctx.tx
        .update(authorityVersions)
        .set({ ...factsOf(own), chain: joined(chain) })
        .where(and(eq(authorityVersions.authorityId, row.id), eq(authorityVersions.version, version.version)));
      const { authority } = own;
      await ctx.tx
        .update(certificateAuthorities)
        .set({ pathLength: authority.pathLength, permitted: authority.permitted, excluded: authority.excluded })
        .where(eq(certificateAuthorities.id, row.id));
      await useVersion(ctx, row, { version: version.version, keyVersion: version.keyVersion, seen: own });
      return fullAuthority(ctx, row.id);
    },
    renew: async (ctx, { params, body }) => {
      const row = await authorityOf(ctx, params.authority, true);
      if (row.kind === "service")
        throw new Refusal("conflict", `${row.name} belongs to somebody else, so there is nothing to renew here.`);
      const next = await certifyAuthority(ctx, row, body);
      ctx.note({ target: row.name, version: next.version, newKey: body.newKey });
      return fullAuthority(ctx, row.id);
    },
    update: async (ctx, { params, body: { connection, settings, dns, ...body } }) => {
      const row = await authorityOf(ctx, params.authority, true);
      const changes = connection !== undefined || settings !== undefined || dns !== undefined;
      if (changes && row.kind !== "service")
        throw wrong("connection", `${row.name} signs here, so it needs no connection and no settings.`);
      const set = {
        ...body,
        ...(changes &&
          (await readService(ctx, row.service as CertificateServiceKind, {
            connection: connection ?? row.connectionId!,
            settings: settings ?? row.settings,
            dns: dns === undefined ? row.dnsConnectionId : dns,
          }))),
      };
      if (changes)
        // What waits may go on with the new ones.
        await ctx.tx
          .update(certificateVersions)
          .set({ tryAt: sql`now()` })
          .where(and(eq(certificateVersions.authorityId, row.id), sql`${certificateVersions.tryAt} is not null`));
      if (Object.keys(set).length)
        await ctx.tx
          .update(certificateAuthorities)
          .set(set)
          .where(eq(certificateAuthorities.id, row.id))
          .catch(taken("an authority", body.name ?? row.name));
      ctx.note({ target: row.name, ...body, ...(changes && { connection, settings, dns }) });
      return fullAuthority(ctx, row.id);
    },
    revoke: async (ctx, { params, body }) => {
      const row = await authorityOf(ctx, params.authority, true);
      ctx.note({ target: row.name, version: body.version, reason: body.reason });
      const [version] = await ctx.tx
        .update(authorityVersions)
        .set({ revokedAt: new Date(), reason: body.reason })
        .where(
          and(
            eq(authorityVersions.authorityId, row.id),
            eq(authorityVersions.version, body.version),
            isNull(authorityVersions.revokedAt),
            sql`${authorityVersions.issuerId} is not null`,
          ),
        )
        .returning();
      if (!version)
        throw new Refusal(
          "conflict",
          "Only a certificate that another authority here has signed, and that was not revoked yet, can be revoked. Nobody stands above a root: its clients have to forget it.",
        );
      await writeList(ctx, version.issuerId!, version.issuerKeyVersion!);
      if (version.version === row.version)
        await ctx.tx
          .update(certificateAuthorities)
          .set({ nextRenewalAt: null })
          .where(eq(certificateAuthorities.id, row.id));
      return fullAuthority(ctx, row.id);
    },
    delete: async (ctx, { params }) => {
      const row = await authorityOf(ctx, params.authority, true);
      ctx.note({ target: row.name });
      const inUse = (why: string) => new Refusal("in_use", `${row.name} ${why}`);
      if ((await familyOf(ctx.tx, row.id)).length > 1) throw inUse("has other authorities below it.");
      const profiles = await ctx.tx
        .select({ name: certificateProfiles.name })
        .from(certificateProfiles)
        .where(eq(certificateProfiles.authorityId, row.id));
      if (profiles.length) throw inUse(`is used by the profile ${profiles.map(({ name }) => name).join(", ")}.`);
      if (await goodOnes(ctx.tx, [row.id])) throw inUse("has signed certificates that are still good.");
      const busy = and(eq(certificateVersions.authorityId, row.id), sql`${certificateVersions.tryAt} is not null`);
      if (await ctx.tx.$count(certificateVersions, busy)) throw inUse("still has an order or a revocation on its way.");
      const revoked = await ctx.tx.$count(
        authorityVersions,
        and(
          eq(authorityVersions.authorityId, row.id),
          sql`${authorityVersions.revokedAt} is not null and ${authorityVersions.endsAt} > now()`,
        ),
      );
      if (revoked) throw inUse("was revoked and has not ended. Whoever asks has to hear that until then.");
      await ctx.tx.delete(certificateAuthorities).where(eq(certificateAuthorities.id, row.id));
      return done;
    },
  });

  const showProfile = (row: ProfileRow, { id, name }: Pick<AuthorityRow, "id" | "name">): ShownProfile => ({
    ...(row as ProfileRow & Pick<ShownProfile, "keyKinds" | "usages">),
    authority: { id, name },
    createdAt: row.createdAt.toISOString(),
  });
  /** A name for a rule that nobody has yet: the one of the service, and then with a number. */
  const freeProfile = async (ctx: Context, name: string) => {
    const rows = await ctx.tx
      .select({ name: certificateProfiles.name })
      .from(certificateProfiles)
      .where(eq(certificateProfiles.projectId, ctx.project.row.id));
    const all = new Set(rows.map((row) => row.name));
    let free = name;
    for (let i = 2; all.has(free); i++) free = `${name}-${i}`;
    return free;
  };
  type Limited = Pick<
    ProfileRow,
    "keyKinds" | "usages" | "name" | "permitted" | "excluded" | "days" | "maxDays" | "steps"
  >;
  const checkProfile = async (ctx: Context, authority: AuthorityRow, profile: Limited) => {
    if (profile.days > profile.maxDays) throw wrong("days", "This is more than the most that the profile allows.");
    await checkSteps(ctx, profile.steps);
    if (authority.kind === "service") {
      const facts = certificateServiceFacts(authority.service!);
      const only = (field: "keyKinds" | "usages") => {
        const others = profile[field].filter((one) => !facts[field].includes(one));
        if (others.length)
          throw wrong(field, `${facts.title} does not sign ${others.join(", ")}, only ${facts[field].join(", ")}.`);
      };
      only("keyKinds");
      only("usages");
      if (profile.maxDays > facts.maxDays)
        throw wrong("maxDays", `${facts.title} signs for ${facts.maxDays} days at most.`);
      return;
    }
    if (authority.version === 0) return;
    const { above } = await readyAuthority(ctx, authority);
    const against = above.find((one) => profile.permitted.length && one.authority && !narrower(profile, one.authority));
    if (against) throw wrong("permitted", `${against.subject.commonName} may not sign for all of this.`);
  };
  type NewProfile = Omit<typeof certificateProfiles.$inferInsert, "orgId" | "projectId" | "authorityId">;
  const addProfile = async (ctx: Context, authority: AuthorityRow, body: NewProfile & { authority?: string }) => {
    const { authority: _, ...values } = body;
    const [row] = await ctx.tx
      .insert(certificateProfiles)
      .values({ ...values, orgId: ctx.org.id, projectId: ctx.project.row.id, authorityId: authority.id })
      .returning()
      .catch(taken("a profile", body.name));
    ctx.note({ target: body.name });
    return row!;
  };
  api.group("certificateProfiles", contract.certificateProfiles, {
    list: async (ctx) => {
      const rows = await ctx.tx
        .select({ row: certificateProfiles, authority: certificateAuthorities })
        .from(certificateProfiles)
        .innerJoin(certificateAuthorities, eq(certificateAuthorities.id, certificateProfiles.authorityId))
        .where(eq(certificateProfiles.projectId, ctx.project.row.id))
        .orderBy(asc(certificateProfiles.name));
      const seen = rows.filter(({ row }) => ctx.project.can("certificates.read", placeOf(row.name)));
      return { items: seen.map(({ row, authority }) => showProfile(row, authority)) };
    },
    create: async (ctx, { body }) => {
      const authority = await authorityOf(ctx, body.authority);
      const limits = {
        permitted: cleanLimits("permitted", body.permitted),
        excluded: cleanLimits("excluded", body.excluded),
      };
      await checkProfile(ctx, authority, { ...body, ...limits });
      return showProfile(await addProfile(ctx, authority, { ...body, ...limits }), authority);
    },
    update: async (ctx, { params, body: { authority: other, ...body } }) => {
      const old = await profileOf(ctx, params.profile);
      const authority = await authorityOf(ctx, other ?? old.authorityId);
      const values = {
        ...body,
        ...(body.permitted && { permitted: cleanLimits("permitted", body.permitted) }),
        ...(body.excluded && { excluded: cleanLimits("excluded", body.excluded) }),
        authorityId: authority.id,
      };
      await checkProfile(ctx, authority, { ...old, ...values } as ProfileRow);
      const [row] = await ctx.tx
        .update(certificateProfiles)
        .set(values as Partial<ProfileRow>)
        .where(eq(certificateProfiles.id, old.id))
        .returning()
        .catch(taken("a profile", body.name ?? old.name));
      ctx.note({ target: old.name, ...body });
      return showProfile(row!, authority);
    },
    delete: async (ctx, { params }) => {
      const row = await profileOf(ctx, params.profile);
      await ctx.tx.delete(certificateProfiles).where(eq(certificateProfiles.id, row.id));
      ctx.note({ target: row.name });
      return done;
    },
  });

  /** A request that a key for signing makes itself. Its name for others is given by whoever may manage the key. */
  const ownRequest = async (ctx: Context, name: string, wish: { commonName?: string | undefined; names: string[] }) => {
    const { id, name: key } = await keyNamed(ctx, name);
    ctx.project.need("keys.manage", keyPlace(key));
    const names = wish.names.map((one) => cleanName(one) ?? one);
    const commonName = wish.commonName ?? names[0];
    if (!commonName) throw wrong("commonName", "Say who signs, such as the name of your company.");
    const { version, request } = await requestWith(ctx, id, { commonName }, names);
    return { request, kms: { id, version } };
  };

  api.group("certificates", contract.certificates, {
    list: async (ctx, { query }) => {
      const profiles = await ctx.tx
        .select()
        .from(certificateProfiles)
        .where(eq(certificateProfiles.projectId, ctx.project.row.id));
      const mine = profiles.filter((row) => ctx.project.can("certificates.read", placeOf(row.name)));
      // What has no profile is for whoever may see all of them.
      const visible = or(
        mine.length
          ? inArray(
              certificates.profileId,
              mine.map(({ id }) => id),
            )
          : undefined,
        ctx.project.can("certificates.read", placeOf(null)) ? isNull(certificates.profileId) : sql`false`,
      );
      const own = and(eq(certificates.projectId, ctx.project.row.id), visible);
      const text = query.search && `%${query.search.replace(/[\\%_]/g, "\\$&")}%`;
      // Those that end first stand at the top, so nobody has to look for them. Those without an end wait for one.
      const ends = sql`coalesce(${certificates.endsAt}, '-infinity'::timestamptz)`;
      const after = query.after
        ? sql`(${ends}, ${certificates.id}) > (
        select coalesce(c.ends_at, '-infinity'::timestamptz), c.id from certificates c where c.id::text = ${query.after})`
        : undefined;
      const profile = query.profile;
      const rows = await shown(ctx)
        .where(
          and(
            own,
            after,
            query.state && sql`${stateOf} = ${query.state}`,
            profile
              ? or(eq(certificateProfiles.name, profile), sql`${certificateProfiles.id}::text = ${profile}`)
              : undefined,
            text
              ? or(
                  ilike(certificates.name, text),
                  sql`exists (select from unnest(${certificates.names}) as one where one ilike ${text})`,
                  exists(
                    ctx.tx
                      .select({ one: sql`1` })
                      .from(certificateVersions)
                      .where(
                        and(
                          eq(certificateVersions.certificateId, certificates.id),
                          sql`${certificateVersions.serial} = lower(replace(${query.search}, ':', ''))`,
                        ),
                      ),
                  ),
                )
              : undefined,
          ),
        )
        .orderBy(asc(ends), asc(certificates.id))
        .limit(query.limit + 1);
      const items = rows.slice(0, query.limit).map(summaryOf);
      const [{ ending } = { ending: 0 }] = await ctx.tx
        .select({ ending: sql<number>`count(*)::int` })
        .from(certificates)
        .where(
          and(
            own,
            sql`${stateOf} in ('ending', 'failed')`,
            or(isNull(certificates.nextTryAt), sql`${certificates.problem} is not null`),
          ),
        );
      return { items, ending, next: rows.length > query.limit ? items.at(-1)!.id : null };
    },
    get: async (ctx, { params }) =>
      detailsOf(ctx, (await certificateOf(ctx, params.certificate, "certificates.read")).row.id),
    create: async (ctx, { body: { profile: name, reason, key, ...wish } }) => {
      const profile = await chosenProfile(ctx, name);
      if (key && wish.request) throw wrong("request", "Send a request or name a key, and not both.");
      const own = key === undefined ? undefined : await ownRequest(ctx, key, wish);
      const made = await issue(ctx, profile, { ...wish, ...own, via: "api" }, { reason });
      return {
        certificate: "certificate" in made ? await detailsOf(ctx, made.certificate.id) : null,
        request: "request" in made ? made.request : null,
      };
    },
    import: async (ctx, { body }) => {
      const { own, chain } = readChain("certificate", body.certificate);
      if (body.key && !belongs(body.key, own.pem)) throw wrong("key", "This key does not belong to the certificate.");
      const [known] = await ctx.tx
        .select({ id: certificateVersions.certificateId })
        .from(certificateVersions)
        .innerJoin(certificates, eq(certificates.id, certificateVersions.certificateId))
        .where(
          and(eq(certificates.projectId, ctx.project.row.id), eq(certificateVersions.fingerprint, own.fingerprint)),
        );
      if (known) throw new Refusal("already_exists", "This certificate is here already.", { id: known.id });
      const facts = {
        name: own.names[0] ?? own.subject.commonName ?? own.serial,
        names: own.names,
        subject: own.subject,
        usages: own.usages,
        keyKind: own.kind ?? own.keyTitle,
        days: Math.max(1, Math.round((own.until.getTime() - own.from.getTime()) / 86_400_000)),
      };
      const seen = { version: 1, seen: own, chain: joined(chain), key: body.key, kms: await keyFor(ctx, own.pem) };
      if (body.replaces) {
        const { row } = await certificateOf(ctx, body.replaces, "certificates.issue", true);
        if (row.profileId) throw wrong("replaces", "This one is renewed here, and not brought along.");
        await ctx.tx.update(certificates).set(facts).where(eq(certificates.id, row.id));
        const next = await addVersion(ctx, { ...row, renewDays: null }, { ...seen, version: row.version + 1 });
        return detailsOf(ctx, next.id);
      }
      ctx.project.need("certificates.issue", placeOf(null));
      const { principal, name } = ctx.actor;
      const [row] = await ctx.tx
        .insert(certificates)
        .values({
          ...facts,
          orgId: ctx.org.id,
          projectId: ctx.project.row.id,
          via: "imported",
          ownerKind: principal.kind,
          ownerId: principal.id,
          ownerName: name,
          hasKey: !!body.key,
          state: "on",
        })
        .returning();
      ctx.note({ target: facts.name });
      return detailsOf(ctx, (await addVersion(ctx, row!, seen)).id);
    },
    renew: async (ctx, { params, body }) => {
      const { row } = await certificateOf(ctx, params.certificate, "certificates.issue", true);
      return { certificate: await detailsOf(ctx, (await renew(ctx, row, body)).certificate.id), request: null };
    },
    update: async (ctx, { params, body: { renewDays } }) => {
      const { row } = await certificateOf(ctx, params.certificate, "certificates.issue", true);
      if (renewDays && !((row.hasKey || row.kmsKeyId) && row.profileId))
        throw wrong("renewDays", "Only a certificate that was issued here with its private key is renewed by itself.");
      const seen = row.startsAt && row.endsAt && { from: row.startsAt, until: row.endsAt };
      await ctx.tx
        .update(certificates)
        .set({ renewDays, nextTryAt: seen && row.state === "on" ? renewalAt(seen, renewDays) : null })
        .where(eq(certificates.id, row.id));
      ctx.note({ renewDays });
      return detailsOf(ctx, row.id);
    },
    revoke: async (ctx, { params, body }) => {
      const { row } = await certificateOf(ctx, params.certificate, "certificates.issue", true);
      return detailsOf(ctx, (await revoke(ctx, row, body.reason as Reason, body.version)).id);
    },
    files: async (ctx, { params, body }) => {
      const { row } = await certificateOf(ctx, params.certificate, "certificates.keys");
      const wanted = body.version ?? row.version;
      const [version] = await ctx.tx
        .select()
        .from(certificateVersions)
        .where(and(eq(certificateVersions.certificateId, row.id), eq(certificateVersions.version, wanted)));
      if (!version?.certificate) throw notFound("This version");
      const { certificate, sealed } = version;
      const key = sealed
        ? (await ctx.project.keys(sealed)).open(sealed, certificatePlace(row.id, wanted)).toString("utf8")
        : null;
      if (body.password && !key)
        throw wrong("password", "The private key is not here, so there is nothing to lock with a password.");
      ctx.note({ version: wanted, key: !!key });
      const pfx =
        body.password && key ? await pfxOf({ certificate, chain: version.chain, key }, body.password) : undefined;
      return {
        version: wanted,
        certificate,
        ...chainParts(version.chain),
        key,
        pfx: pfx ? Buffer.from(pfx).toString("base64") : null,
      };
    },
    delete: async (ctx, { params }) => {
      const { row } = await certificateOf(ctx, params.certificate, "certificates.manage", true);
      const still = await ctx.tx.$count(
        certificateVersions,
        and(
          eq(certificateVersions.certificateId, row.id),
          sql`${certificateVersions.authorityId} is not null`,
          gt(certificateVersions.endsAt, new Date()),
          // What another one has signed and taken back again, they tell about themselves.
          sql`(${certificateVersions.keyVersion} is not null or ${certificateVersions.revokedAt} is null)`,
        ),
      );
      const open = and(
        eq(certificateVersions.certificateId, row.id),
        sql`${certificateVersions.tryAt} is not null and (${certificateVersions.certificate} is null or ${certificateVersions.revokedAt} is not null)`,
      );
      if (await ctx.tx.$count(certificateVersions, open))
        throw new Refusal(
          "in_use",
          "The authority still has to hear something about it. Revoke it, and try again after a while.",
        );
      if (still)
        throw new Refusal(
          "in_use",
          "It has not ended yet. Revoke it, and it can be forgotten once its time is over: until then everybody who asks has to hear that it was revoked.",
        );
      await ctx.tx.delete(certificates).where(eq(certificates.id, row.id));
      return done;
    },
  });
}
