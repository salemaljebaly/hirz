import { type Authority, BadRequest, fingerprintOf, requestedKey } from "@hirz/certificates";
import type { Settings } from "@hirz/config";
import { type AnswerInput, contract } from "@hirz/contracts";
import { isDuplicate, kmipCertificates, kmipClients, kmsKeys } from "@hirz/db";
import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import type { Context } from "../../core/context";
import { notFound, Refusal } from "../../core/errors";
import type { Api } from "../../core/server";
import { issue, kmipAuthority } from "./authority";

type Client = AnswerInput<typeof contract.kmip.list>["items"][number];

/** The names in the certificate of this server. The first is the one we tell people. */
export const kmipNames = ({ HIRZ_KMIP_NAMES, HIRZ_URL }: Settings) =>
  HIRZ_KMIP_NAMES.length ? HIRZ_KMIP_NAMES : [new URL(HIRZ_URL).hostname.replace(/^\[|\]$/g, "")];

export function kmipModule(api: Api) {
  const { settings } = api.services;
  const port = settings.HIRZ_KMIP_PORT;
  const [host] = kmipNames(settings);
  const address = port ? `${host!.includes(":") ? `[${host}]` : host}:${port}` : null;
  let authority: Promise<Authority> | undefined;
  const authorityOf = ({ services }: Context) => {
    authority ??= kmipAuthority(services);
    authority.catch(() => (authority = undefined));
    return authority;
  };

  const all = async (ctx: Context, id?: string): Promise<Client[]> => {
    const rows = await ctx.tx
      .select({
        client: kmipClients,
        keys: sql<number>`(select count(*)::int from ${kmsKeys} k where k.kmip_client_id = kmip_clients.id and k.remove_at is null)`,
        expiresAt: sql<
          string | null
        >`(select to_json(max(c.expires_at)) from ${kmipCertificates} c where c.client_id = kmip_clients.id)`,
      })
      .from(kmipClients)
      .where(and(eq(kmipClients.projectId, ctx.project.row.id), id === undefined ? undefined : eq(kmipClients.id, id)))
      .orderBy(asc(kmipClients.name));
    return rows.map(({ client, keys, expiresAt }) => ({
      ...{ id: client.id, name: client.name, keys, lastAddress: client.lastAddress },
      expiresAt: expiresAt && new Date(expiresAt).toISOString(),
      lastUsedAt: client.lastUsedAt?.toISOString() ?? null,
      createdAt: client.createdAt.toISOString(),
    }));
  };
  const find = async (ctx: Context, id: string) => {
    const [found] = await all(ctx, id);
    if (!found) throw notFound("The client");
    ctx.note({ target: found.name });
    return found;
  };
  const give = async (
    ctx: Context,
    { id, name }: { id: string; name: string },
    { days, request }: { days: number; request?: string | undefined },
  ) => {
    if (!address)
      throw new Refusal(
        "conflict",
        "This server does not speak KMIP. Whoever runs it has to set HIRZ_KMIP_PORT first.",
      );
    const authority = await authorityOf(ctx);
    const subject = { name, days, for: "client" as const, names: [`urn:hirz:kmip:${id}`] };
    let made: { certificate: string; key: string | null };
    try {
      made = request
        ? { certificate: await authority.sign({ ...subject, key: await requestedKey(request) }), key: null }
        : await issue(authority, subject);
    } catch (error) {
      if (!(error instanceof BadRequest)) throw error;
      throw new Refusal("invalid_request", error.message, {
        problems: [{ field: "body.request", problem: error.message }],
      });
    }
    const fingerprint = fingerprintOf(made.certificate);
    await ctx.tx.insert(kmipCertificates).values({
      ...{ fingerprint, clientId: id, orgId: ctx.org.id },
      expiresAt: new Date(Date.now() + days * 86_400_000),
    });
    ctx.note({ fingerprint, days });
    return { fingerprint, answer: { ...(await find(ctx, id)), ...made, authority: authority.certificate, address } };
  };

  api.group("kmip", contract.kmip, {
    list: async (ctx) => ({
      address,
      authority: address && (await authorityOf(ctx)).certificate,
      items: await all(ctx),
    }),
    create: async (ctx, { body: { name, ...certificate } }) => {
      const [client] = await ctx.tx
        .insert(kmipClients)
        .values({ orgId: ctx.org.id, projectId: ctx.project.row.id, name })
        .returning()
        .catch((error) => {
          if (isDuplicate(error))
            throw new Refusal("already_exists", "There is a client with this name in the project.");
          throw error;
        });
      return (await give(ctx, client!, certificate)).answer;
    },
    renew: async (ctx, { params, body: { endOthers, ...certificate } }) => {
      const { answer, fingerprint } = await give(ctx, await find(ctx, params.client), certificate);
      ctx.note({ endOthers });
      if (endOthers)
        await ctx.tx
          .delete(kmipCertificates)
          .where(and(eq(kmipCertificates.clientId, answer.id), ne(kmipCertificates.fingerprint, fingerprint)));
      return answer;
    },
    delete: async (ctx, { params }) => {
      const { id } = await find(ctx, params.client);
      const kept = await ctx.tx.$count(kmsKeys, and(eq(kmsKeys.kmipClientId, id), isNull(kmsKeys.removeAt)));
      await ctx.tx.delete(kmipClients).where(eq(kmipClients.id, id));
      ctx.note({ keys: kept });
      return { keys: kept };
    },
  });
}
