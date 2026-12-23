import { randomBytes, X509Certificate } from "node:crypto";
import { cleanName, fingerprintOf, pemOf, readCertificate, readRequest, typeOf } from "@hirz/certificates";
import type { CertificateClientKind } from "@hirz/contracts";
import { type AnswerInput, contract } from "@hirz/contracts";
import { sameBytes, sha256 } from "@hirz/crypto";
import {
  acmeAccounts,
  certificateClients,
  certificateOrders,
  certificateProfiles,
  certificates,
  certificateVersions,
  requests,
  type Transaction,
} from "@hirz/db";
import { and, asc, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { isUuid } from "../../core/access";
import { asSystem } from "../../core/as-system";
import type { Context, Services } from "../../core/context";
import { done, notFound, Refusal } from "../../core/errors";
import type { Api } from "../../core/server";
import { DAY, pemsIn, wrong } from "./authorities";
import {
  authorityHere,
  type CertificateRow,
  type CertificateVersion,
  chosenProfile,
  issue,
  type Made,
  type ProfileRow,
  renew,
  taken,
} from "./issue";
import { isOpen } from "./orders";

export type ClientRow = typeof certificateClients.$inferSelect;
export type OrderRow = typeof certificateOrders.$inferSelect;
export const clientPlace = (client: string) => ({ use: "certificate-client", client });
const lengths: Record<CertificateClientKind, number> = { acme: 32, est: 24, scep: 16, windows: 24 };
const paths: Record<CertificateClientKind, (id: string) => string> = {
  acme: (id) => `/acme/${id}/directory`,
  est: (id) => `/.well-known/est/${id}`,
  scep: (id) => `/scep/${id}`,
  windows: (id) => `/windows/${id}/policy`,
};
export const addressOf = ({ settings }: Services, { id, kind }: Pick<ClientRow, "id" | "kind">) =>
  settings.HIRZ_URL + paths[kind](id);
const answer = (
  ctx: Context,
  row: ClientRow,
  profile: { id: string; name: string },
  accounts = 0,
): AnswerInput<typeof contract.certificateClients.list>["items"][number] => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  profile,
  open: !!row.settings.open,
  prove: !!row.settings.prove,
  address: addressOf(ctx.services, row),
  accounts,
  lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  problem: row.problem ? { text: row.problem, at: row.problemAt!.toISOString() } : null,
  createdAt: row.createdAt.toISOString(),
});

export function clientRoutes(api: Api) {
  api.group("certificateClients", contract.certificateClients, {
    list: async (ctx) => {
      const rows = await ctx.tx
        .select({
          row: certificateClients,
          profile: { id: certificateProfiles.id, name: certificateProfiles.name },
          accounts: sql<number>`(select count(*)::int from acme_accounts a where a.client_id = certificate_clients.id)`,
        })
        .from(certificateClients)
        .innerJoin(certificateProfiles, eq(certificateProfiles.id, certificateClients.profileId))
        .where(eq(certificateClients.projectId, ctx.project.row.id))
        .orderBy(asc(certificateClients.id));
      return { items: rows.map(({ row, profile, accounts }) => answer(ctx, row, profile, accounts)) };
    },
    create: async (ctx, { body }) => {
      const { kind, name } = body;
      if (kind !== "acme" && (body.open || body.prove))
        throw wrong(body.open ? "open" : "prove", "Only ACME has a way to prove a name.");
      const profile = await chosenProfile(ctx, body.profile);
      // Such a device encrypts its request for the authority, so the key of that has to be here.
      if (kind === "scep") await authorityHere(ctx, profile);
      const secret = randomBytes(lengths[kind]).toString("base64url");
      const id = Bun.randomUUIDv7();
      const [row] = await ctx.tx
        .insert(certificateClients)
        .values({
          ...{ id, orgId: ctx.org.id, projectId: ctx.project.row.id, profileId: profile.id, name, kind },
          // Without a key the proof is all that there is.
          ...(kind === "acme" && { settings: { open: body.open, prove: body.prove || body.open } }),
          sealed: (await ctx.project.keys()).seal(secret, clientPlace(id)),
        })
        .returning()
        .catch(taken("a program", name));
      ctx.note({ target: name, kind, profile: profile.name });
      return { ...answer(ctx, row!, { id: profile.id, name: profile.name }), user: id, secret };
    },
    delete: async (ctx, { params }) => {
      const [row] = await ctx.tx
        .delete(certificateClients)
        .where(
          and(
            eq(certificateClients.projectId, ctx.project.row.id),
            sql`(${certificateClients.id}::text = ${params.client} or ${certificateClients.name} = ${params.client})`,
          ),
        )
        .returning();
      if (!row) throw notFound("The program");
      ctx.note({ target: row.name });
      return done;
    },
  });
}

/** What a protocol works with: the program behind this address, and its rules. */
export type Visit = { ctx: Context; client: ClientRow; profile: ProfileRow; secret: string };
type Caller = { ip: string; client: string | null; action?: string };
/** Runs work for a program in its own project. Gives nothing when there is no such program. */
export async function visiting<T>(
  services: Services,
  kind: CertificateClientKind,
  id: string,
  caller: Caller,
  work: (visit: Visit) => Promise<T>,
): Promise<T | undefined> {
  if (!isUuid(id)) return;
  const [found] = await services.system
    .select({ orgId: certificateClients.orgId, projectId: certificateClients.projectId, name: certificateClients.name })
    .from(certificateClients)
    .where(and(eq(certificateClients.id, id), eq(certificateClients.kind, kind)));
  if (!found) return;
  const { ip, action } = caller;
  const who = { id, name: found.name, ip, client: caller.client ?? kind, ...(action && { action }) };
  return asSystem(services, found, who, async (ctx) => {
    const [row] = await ctx.tx
      .select({ client: certificateClients, profile: certificateProfiles })
      .from(certificateClients)
      .innerJoin(certificateProfiles, eq(certificateProfiles.id, certificateClients.profileId))
      .where(eq(certificateClients.id, id));
    if (!row) return;
    const keys = await ctx.project.keys(row.client.sealed);
    const secret = keys.open(row.client.sealed, clientPlace(id)).toString();
    return work({ ctx, ...row, secret });
  });
}
/** Keeps why a client got nothing, after everything else about this try was undone. */
export const tellProblem = async ({ system }: Services, client: string, problem: string) => {
  if (!isUuid(client)) return;
  const values = { problem: problem.slice(0, 500), problemAt: new Date() };
  await system.update(certificateClients).set(values).where(eq(certificateClients.id, client));
};
export const used = (tx: Transaction, client: ClientRow) =>
  tx
    .update(certificateClients)
    .set({ lastUsedAt: new Date(), problem: null, problemAt: null })
    .where(
      and(
        eq(certificateClients.id, client.id),
        sql`(${certificateClients.problem} is not null or ${certificateClients.lastUsedAt} is null or ${certificateClients.lastUsedAt} < now() - interval '1 minute')`,
      ),
    );

type Door = Pick<Visit, "ctx" | "client">;
/** What the client sent: its request, or only what we make a key for. */
type Sent = { request?: string; commonName?: string | undefined };

/**
 * Turns an order into a certificate. `before` is the certificate that it
 * renews, once the client has shown that this one is its own. Then nobody has
 * to say yes a second time.
 */
export async function fulfil(
  { ctx, client, profile }: Visit,
  order: OrderRow,
  sent: Sent,
  before: CertificateRow | undefined,
): Promise<OrderRow> {
  const set = async (values: Partial<OrderRow>) =>
    (await ctx.tx.update(certificateOrders).set(values).where(eq(certificateOrders.id, order.id)).returning())[0]!;
  await used(ctx.tx, client);
  if (before?.profileId === profile.id) {
    return set(gotten(await renew(ctx, before, sent)));
  }
  const wish = { names: order.names, ...sent, via: client.kind, ...(!sent.request && { renewDays: null }) };
  const made = await issue(ctx, profile, wish, { order: order.id });
  return "certificate" in made
    ? set(gotten(made))
    : set({ state: "waiting", requestId: made.request, expiresAt: new Date(Date.now() + 8 * DAY) });
}
/** The certificate of an order. From an authority of others it is not there yet. */
export const gotten = ({ certificate: row, version }: Made): Partial<OrderRow> => ({
  ...{ state: "done", certificateId: row.id, version },
  ...(row.version !== version && { expiresAt: new Date(Date.now() + 30 * DAY) }),
});
/** The good certificate that this client, or this account of it, already has for exactly these names. */
export async function lastOf({ ctx, client }: Door, names: string[], more: { account?: string; name?: string } = {}) {
  const wanted = [...names].sort().join();
  const rows = await ctx.tx
    .select({ row: certificates })
    .from(certificateOrders)
    .innerJoin(certificates, eq(certificates.id, certificateOrders.certificateId))
    .where(
      and(
        eq(certificateOrders.clientId, client.id),
        more.account ? eq(certificateOrders.accountId, more.account) : isNull(certificateOrders.accountId),
        stillGood(),
        names.length ? sql`${certificates.names} @> ${sql.param(names, certificates.names)}` : undefined,
        !names.length && more.name ? eq(certificates.name, more.name) : undefined,
      ),
    )
    .orderBy(desc(certificateOrders.id))
    .limit(100);
  return rows.find(({ row }) => [...row.names].sort().join() === wanted)?.row;
}
const stillGood = () => and(eq(certificates.state, "on"), sql`${certificates.endsAt} > now()`);

/** Whose certificate this is, when this client got it from us and it still counts. */
export async function holderOf({ ctx, client }: Door, pem: string) {
  const [found] = await ctx.tx
    .select({ row: certificates, version: certificateVersions })
    .from(certificateVersions)
    .innerJoin(certificates, eq(certificates.id, certificateVersions.certificateId))
    .where(
      and(
        eq(certificateVersions.fingerprint, fingerprintOf(pem)),
        isNull(certificateVersions.revokedAt),
        gt(certificateVersions.endsAt, new Date()),
        stillGood(),
        sql`exists (select 1 from certificate_orders o where o.client_id = ${client.id} and o.certificate_id = certificates.id)`,
      ),
    );
  return found;
}

export type Asked = {
  /** The request for a certificate. */
  request: string | Uint8Array;
  /** What makes two tries the same wish. */
  reference: string;
  /** Whether it knows the secret of the client. */
  knows: boolean;
  /** The certificate that it has shown to be its own. */
  own?: CertificateRow | undefined;
  /** Only the names count, and we make the key. */
  makeKey?: boolean;
  /**
   * Whether a client that comes again has not seen this certificate yet. For
   * protocols where nobody can tell, a certificate is handed out once, and the
   * same request after that is a new wish.
   */
  unseen?: (version: CertificateVersion) => boolean;
};
export type Enrolled =
  | { state: "done"; version: CertificateVersion; order: string }
  | { state: "waiting"; order: string }
  | { state: "refused"; problem: string; order?: string };

/** For the protocols where one message asks for one certificate. */
export async function enrol(visit: Visit, asked: Asked): Promise<Enrolled> {
  const { ctx, client, profile } = visit;
  const { tx } = ctx;
  const no = () =>
    new Refusal("not_allowed", "Without the secret a certificate can only be renewed, with the same names.");
  // What another one asked for is not handed to who only knows its number.
  if (!asked.knows && !asked.own) throw no();
  const mine = and(eq(certificateOrders.clientId, client.id), eq(certificateOrders.reference, asked.reference));
  const [last] = await tx.select().from(certificateOrders).where(mine).for("update");
  if (last) {
    const now = await outcomeOf(visit, last);
    if (now.state !== "done" && last.expiresAt > new Date()) return now;
    const unseen = now.state === "done" && (asked.unseen?.(now.version) ?? true);
    if (!unseen || !asked.unseen) await forget(tx, last);
    if (unseen) return now;
  }
  const { names: listed, subject, key, machine } = readRequest(asked.request);
  const host = subject.commonName ? cleanName(subject.commonName) : undefined;
  const named = listed.length || subject.commonName ? listed : [machine ?? ""].filter(Boolean);
  const names = !named.length && host && typeOf(host) === "dns" && host.includes(".") ? [host] : named;
  const known = await lastOf(visit, names, { ...(subject.commonName && { name: subject.commonName }) });
  const sameKey = async (row: CertificateRow) => {
    const [version] = await tx.select().from(certificateVersions).where(currentOf(row));
    return !!version?.certificate && new X509Certificate(version.certificate).publicKey.equals(key);
  };
  if (!asked.knows && known?.id !== asked.own?.id) throw no();
  // With the secret alone anybody who knows it could take over a name that somebody said yes to.
  const renews =
    known &&
    known.hasKey === !!asked.makeKey &&
    (known.id === asked.own?.id || !profile.steps.length || (await sameKey(known)));
  const [order] = await tx
    .insert(certificateOrders)
    .values({
      ...{ orgId: ctx.org.id, clientId: client.id, reference: asked.reference, names },
      ...{ state: "open", expiresAt: new Date(Date.now() + DAY) },
    })
    .returning();
  const sent = asked.makeKey
    ? { commonName: subject.commonName }
    : { request: typeof asked.request === "string" ? asked.request : pemOf("CERTIFICATE REQUEST", asked.request) };
  const outcome = await outcomeOf(visit, await fulfil(visit, order!, sent, renews ? known : undefined));
  if (outcome.state === "done" && !asked.unseen) await forget(tx, order!);
  return outcome;
}
/** From now on the same request is a new wish. */
export const forget = (tx: Transaction, { id }: OrderRow) =>
  tx.update(certificateOrders).set({ reference: null }).where(eq(certificateOrders.id, id));
const currentOf = (row: CertificateRow) =>
  and(eq(certificateVersions.certificateId, row.id), eq(certificateVersions.version, row.version));

/** Where an order stands. When nobody said yes, or it was taken back in between, it stays without a certificate. */
export async function outcomeOf({ ctx: { tx } }: Pick<Visit, "ctx">, order: OrderRow): Promise<Enrolled> {
  if (order.state === "done" && order.certificateId) {
    const [version] = await tx
      .select()
      .from(certificateVersions)
      .where(
        and(
          eq(certificateVersions.certificateId, order.certificateId),
          eq(certificateVersions.version, order.version!),
        ),
      );
    if (version?.certificate) return { state: "done", version, order: order.id };
    if (isOpen(version)) return { state: "waiting", order: order.id };
    if (version?.problem) return { state: "refused", problem: version.problem };
  }
  if (order.state === "waiting") {
    const [request] = await tx
      .select({ status: requests.status })
      .from(requests)
      .where(eq(requests.id, order.requestId!));
    if (request?.status === "open") return { state: "waiting", order: order.id };
  }
  return { state: "refused", problem: order.problem ?? "Nobody said yes to this certificate." };
}
export async function outcomeFor(visit: Visit, reference: string): Promise<Enrolled> {
  const [order] = await visit.ctx.tx
    .select()
    .from(certificateOrders)
    .where(and(eq(certificateOrders.clientId, visit.client.id), eq(certificateOrders.reference, reference)));
  return order ? outcomeOf(visit, order) : { state: "refused", problem: "Nobody asked for this." };
}
/** An order as a whole number, for programs that know only those. */
export const numberOf = (order: string) => Number.parseInt(order.slice(-8), 16) & 0x7fffffff;
export async function orderBy({ ctx, client }: Door, number: string) {
  const own = sql`(('x' || right(${certificateOrders.id}::text, 8))::bit(32)::int & 2147483647)::text`;
  const [order] = await ctx.tx
    .select()
    .from(certificateOrders)
    .where(and(eq(certificateOrders.clientId, client.id), sql`${own} = ${number}`))
    .orderBy(desc(certificateOrders.id))
    .limit(1);
  return order;
}
/** The certificate and those in between, without the root: whoever trusts it has it already. */
export const servedChain = ({ certificate, chain }: CertificateVersion) => [
  certificate!,
  ...pemsIn(chain).filter((pem) => !readCertificate(pem).selfSigned),
];
/** Compares without giving away how much of it was right. */
export const knowsSecret = (visit: Visit, given: string | undefined) =>
  given !== undefined && sameBytes(Buffer.from(sha256(given)), Buffer.from(sha256(visit.secret)));

export { acmeAccounts, certificateOrders };
