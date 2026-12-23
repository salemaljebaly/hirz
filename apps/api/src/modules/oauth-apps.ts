import { createHash } from "node:crypto";
import { type AnswerInput, contract } from "@hirz/contracts";
import { hashToken, newToken, sha256 } from "@hirz/crypto";
import { agentCodes, inOrganization, oauthApps, outer, type Rule, type Transaction, tokens } from "@hirz/db";
import { can, organizationActions, projectActions } from "@hirz/permissions";
import { and, asc, eq, gt, isNull, or, sql } from "drizzle-orm";
import type { Context as Http } from "hono";
import { isUuid, parentsLive, personById, standing } from "../core/access";
import { record } from "../core/audit";
import type { Actor, Context } from "../core/context";
import { cutOffLeases } from "../core/cut-off";
import { done, notFound, Refusal } from "../core/errors";
import { limit } from "../core/limits";
import type { Api, Vars } from "../core/server";
import { hintOf } from "./tokens";

type App = typeof oauthApps.$inferSelect;
type Token = typeof tokens.$inferSelect;
const says: Record<string, string> = { ...organizationActions, ...projectActions };
const month = 30 * 86_400_000;
const exchange = "urn:ietf:params:oauth:grant-type:token-exchange";
const accessToken = "urn:ietf:params:oauth:token-type:access_token";

/**
 * Rules cut down to a plain list of actions. What was narrowed to a place
 * stays narrowed, and what was denied stays denied, so the result can only be
 * the same or less.
 */
export function narrowed(rules: Rule[] | null, scopes: string[]): Rule[] {
  if (!rules) return [{ effect: "allow", actions: scopes }];
  return rules.flatMap((rule) => {
    if (rule.effect === "deny") return [rule];
    const actions = scopes.filter((scope) =>
      can([{ effect: "allow", actions: rule.actions }], scope as "project.read"),
    );
    return actions.length ? [{ ...rule, actions }] : [];
  });
}

export function oauthAppsModule(api: Api) {
  const { services } = api;
  const site = services.settings.HIRZ_URL;
  const show = (row: App, people: number): AnswerInput<typeof contract.oauthApps.list>["items"][number] => ({
    id: row.id,
    name: row.name,
    hint: row.hint,
    redirectUris: row.redirectUris,
    scopes: row.scopes,
    mayExchange: row.mayExchange,
    tokenSeconds: row.tokenSeconds,
    people,
    createdAt: row.createdAt.toISOString(),
  });
  const count = sql<number>`(select count(distinct principal_id)::int from tokens t where t.app_id = ${outer(oauthApps.id)}
    and t.kind = 'refresh' and t.revoked_at is null and t.expires_at > now())`;
  const appOf = async (tx: Pick<Transaction, "select">, id: string) => {
    const [row] = isUuid(id) ? await tx.select().from(oauthApps).where(eq(oauthApps.id, id)) : [];
    if (!row) throw notFound("The program");
    return row;
  };
  const check = (body: { scopes?: string[] | undefined; redirectUris?: string[] | undefined }) => {
    const unknown = body.scopes?.find((scope) => !(scope in says));
    if (unknown) throw new Refusal("invalid_request", `There is no action called ${unknown}.`);
    for (const text of body.redirectUris ?? []) {
      const url = new URL(text);
      const near = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
      if ((url.protocol !== "https:" && !(near && url.protocol === "http:")) || url.hash || url.username)
        throw new Refusal("invalid_request", "Use https, or http on this computer.");
    }
  };
  /** What is asked for, as far as the program may ask at all. */
  const wanted = (app: App, scope: string | undefined) => {
    const asked = scope?.split(/\s+/).filter(Boolean) ?? app.scopes;
    const beyond = asked.find((name) => !app.scopes.includes(name));
    if (beyond) throw new Refusal("invalid_request", `This program may not ask for ${beyond}.`, { scope: beyond });
    return [...new Set(asked)];
  };
  const known = (app: App, uri: string) => {
    if (!app.redirectUris.includes(uri))
      throw new Refusal("invalid_request", "This program returns to another address.");
    return new URL(uri);
  };

  api.group("oauthApps", contract.oauthApps, {
    list: async (ctx) => {
      const rows = await ctx.tx.select({ app: oauthApps, count }).from(oauthApps).orderBy(asc(oauthApps.name));
      return { items: rows.map((r) => show(r.app, r.count)) };
    },
    create: async (ctx, { body }) => {
      check(body);
      const clientSecret = newToken("hzs");
      const [row] = await ctx.tx
        .insert(oauthApps)
        .values({ orgId: ctx.org.id, ...body, hash: hashToken(clientSecret), hint: hintOf(clientSecret) })
        .returning();
      ctx.note({ target: body.name, scopes: body.scopes, mayExchange: body.mayExchange });
      return { ...show(row!, 0), clientSecret };
    },
    update: async (ctx, { params, body: { newSecret, ...body } }) => {
      check(body);
      const old = await appOf(ctx.tx, params.app);
      const clientSecret = newSecret ? newToken("hzs") : null;
      const [row] = await ctx.tx
        .update(oauthApps)
        .set({ ...body, ...(clientSecret && { hash: hashToken(clientSecret), hint: hintOf(clientSecret) }) })
        .where(eq(oauthApps.id, old.id))
        .returning();
      if (body.scopes) {
        const held = await ctx.tx
          .select()
          .from(tokens)
          .where(and(eq(tokens.appId, old.id), isNull(tokens.revokedAt)));
        for (const token of held)
          await ctx.tx
            .update(tokens)
            .set({ limits: narrowed(token.limits, body.scopes) })
            .where(eq(tokens.id, token.id));
      }
      ctx.note({ target: old.name, ...body, newSecret: !!newSecret });
      const [counted] = await ctx.tx.select({ count }).from(oauthApps).where(eq(oauthApps.id, old.id));
      return { ...show(row!, counted!.count), clientSecret };
    },
    delete: async (ctx, { params }) => {
      const old = await appOf(ctx.tx, params.app);
      await ctx.tx.delete(oauthApps).where(eq(oauthApps.id, old.id));
      await cutOffLeases(ctx.services, ctx.tx);
      ctx.note({ target: old.name });
      return done;
    },
    look: async (ctx, { query }) => {
      const app = await appOf(ctx.tx, query.client_id);
      const back = known(app, query.redirect_uri);
      return {
        name: app.name,
        returnsTo: back.host,
        scopes: wanted(app, query.scope).map((action) => ({ action, says: says[action]! })),
      };
    },
    approve: async (ctx: Context, { body }) => {
      if (!ctx.actor.sessionId || ctx.actor.assumedBy)
        throw new Refusal("not_allowed", "Allow programs signed in to the dashboard as yourself.");
      const app = await appOf(ctx.tx, body.client_id);
      const back = known(app, body.redirect_uri);
      const scopes = wanted(app, body.scope);
      const code = newToken("hzc");
      await services.system.insert(agentCodes).values({
        hash: hashToken(code),
        organizationId: ctx.org.id,
        userId: ctx.actor.id,
        name: app.name,
        clientId: app.id,
        redirectUri: body.redirect_uri,
        challenge: body.code_challenge,
        limits: narrowed(null, scopes),
        days: 30,
        expiresAt: new Date(Date.now() + 120_000),
      });
      back.searchParams.set("code", code);
      if (body.state !== undefined) back.searchParams.set("state", body.state);
      back.searchParams.set("iss", site);
      ctx.note({ target: app.name, scopes });
      return { redirect: back.href };
    },
  });
}

/** `Authorization: Basic` or the form, as OAuth lets programs choose. */
function credentials(c: Http<Vars>, form: Record<string, string>) {
  const basic = /^Basic\s+(\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1];
  if (!basic) return { id: String(form.client_id ?? ""), secret: String(form.client_secret ?? "") };
  const [id = "", secret = ""] = Buffer.from(basic, "base64").toString().split(":").map(decodeURIComponent);
  return { id, secret };
}
/** A program of the customer asks for a token. Nothing comes back when it is not one of those. */
export async function appToken(api: Api, c: Http<Vars>, form: Record<string, string>): Promise<Response | undefined> {
  const { services } = api;
  const { id, secret } = credentials(c, form);
  if (!isUuid(id)) return;
  const wrong = (error: string, error_description: string, status = 400) =>
    c.json({ error, error_description }, status as 400);
  const { ip, id: requestId } = c.get("info");
  await limit(services.system, `oauth-app/${id}/${ip}`, 600, 60);
  const [app] = await services.system.select().from(oauthApps).where(eq(oauthApps.id, id));
  if (!app || sha256(hashToken(secret)) !== sha256(app.hash))
    return wrong("invalid_client", "This program is not known.", 401);
  const { orgId } = app;
  const refused = () => wrong("invalid_grant", "This is not valid any more.");
  type Made = { token: string; refresh?: string; seconds: number; scopes: string[]; exchanged?: boolean };
  const answer = ({ token, refresh, seconds, scopes, exchanged }: Made) =>
    c.json({
      access_token: token,
      token_type: "Bearer",
      expires_in: seconds,
      scope: scopes.join(" "),
      ...(refresh && { refresh_token: refresh }),
      ...(exchanged && { issued_token_type: accessToken }),
    });
  const scopesOf = (limits: Rule[] | null) => [
    ...new Set((limits ?? []).filter((r) => r.effect === "allow").flatMap((r) => r.actions)),
  ];
  /** Whoever the token is for must still belong here. */
  const forPerson = async (tx: Transaction, userId: string, action: string, make: () => Promise<Made>) => {
    const person = await personById(services.system, userId);
    if (!person) return;
    const actor: Actor = { kind: "user", principal: { kind: "user", id: userId }, ...person, limits: null };
    if (!(await standing(tx, actor))) return;
    const made = await make();
    await record(tx, {
      orgId,
      actor,
      action,
      outcome: "allowed",
      target: app.name,
      projectId: undefined,
      ip,
      client: c.req.header("user-agent") ?? null,
      requestId,
      details: { scopes: made.scopes },
    });
    return made;
  };
  const access = async (tx: Transaction, parent: Token, limits: Rule[], until: Date) => {
    const token = newToken("hzo");
    await tx.insert(tokens).values({
      orgId,
      kind: "oauth",
      principalKind: "user",
      principalId: parent.principalId,
      parentId: parent.id,
      appId: app.id,
      name: app.name,
      hash: hashToken(token),
      hint: hintOf(token),
      limits,
      networks: parent.networks,
      expiresAt: until,
    });
    return { token, seconds: Math.max(0, Math.floor((until.getTime() - Date.now()) / 1000)), scopes: scopesOf(limits) };
  };
  const soon = () => new Date(Date.now() + app.tokenSeconds * 1000);

  if (form.grant_type === "authorization_code") {
    // Taken away before it is checked, so a wrong guess also ends it.
    const [row] = await services.system
      .delete(agentCodes)
      .where(eq(agentCodes.hash, hashToken(String(form.code))))
      .returning();
    const challenge = createHash("sha256").update(String(form.code_verifier)).digest("base64url");
    if (
      !row ||
      row.expiresAt < new Date() ||
      row.clientId !== app.id ||
      row.redirectUri !== form.redirect_uri ||
      row.challenge !== challenge
    )
      return refused();
    const made = await inOrganization(services.app, orgId, (tx) =>
      forPerson(tx, row.userId, "oauthApps.token", async () => {
        const refreshId = Bun.randomUUIDv7();
        const refresh = `hzr_${refreshId}.${newToken("x").slice(2)}`;
        const [parent] = await tx
          .insert(tokens)
          .values({
            id: refreshId,
            orgId,
            kind: "refresh",
            principalKind: "user",
            principalId: row.userId,
            appId: app.id,
            name: app.name,
            hash: hashToken(refresh),
            hint: hintOf(refresh),
            limits: narrowed(row.limits, app.scopes),
            expiresAt: new Date(Date.now() + month),
          })
          .returning();
        return { ...(await access(tx, parent!, parent!.limits!, soon())), refresh };
      }),
    );
    return made ? answer(made) : refused();
  }
  if (form.grant_type === "refresh_token") {
    const given = String(form.refresh_token);
    const refreshId = /^hzr_([0-9a-f-]{36})\./.exec(given)?.[1] ?? "";
    if (!isUuid(refreshId)) return refused();
    const made = await inOrganization(services.app, orgId, async (tx) => {
      const [parent] = await tx
        .select()
        .from(tokens)
        .where(and(eq(tokens.id, refreshId), eq(tokens.kind, "refresh"), eq(tokens.appId, app.id)))
        .for("update");
      if (!parent || parent.revokedAt || parent.expiresAt! < new Date()) return;
      if (parent.hash !== hashToken(given)) {
        // An old one came back, so two parties hold the same thing. Both are cut off.
        await tx.update(tokens).set({ revokedAt: new Date() }).where(eq(tokens.id, parent.id));
        await cutOffLeases(services, tx);
        return;
      }
      return forPerson(tx, parent.principalId, "oauthApps.refresh", async () => {
        const refresh = `hzr_${parent.id}.${newToken("x").slice(2)}`;
        await tx
          .update(tokens)
          .set({ hash: hashToken(refresh), lastUsedAt: new Date(), expiresAt: new Date(Date.now() + month) })
          .where(eq(tokens.id, parent.id));
        const scopes = form.scope?.split(/\s+/).filter(Boolean) ?? app.scopes;
        return { ...(await access(tx, parent, narrowed(parent.limits, scopes), soon())), refresh };
      });
    });
    return made ? answer(made) : refused();
  }
  if (form.grant_type === exchange) {
    if (!app.mayExchange) return wrong("unauthorized_client", "This program may not exchange tokens.");
    if (form.subject_token_type !== accessToken) return wrong("invalid_request", "Only access tokens are exchanged.");
    const scopes = String(form.scope ?? "")
      .split(/\s+/)
      .filter(Boolean);
    if (!scopes.length || scopes.some((scope) => !app.scopes.includes(scope)))
      return wrong("invalid_scope", "Name scopes that this program may ask for.");
    const made = await inOrganization(services.app, orgId, async (tx) => {
      const [subject] = await tx
        .select()
        .from(tokens)
        .where(
          and(
            eq(tokens.hash, hashToken(String(form.subject_token))),
            eq(tokens.principalKind, "user"),
            or(eq(tokens.kind, "personal"), eq(tokens.kind, "oauth")),
            isNull(tokens.revokedAt),
            or(isNull(tokens.expiresAt), gt(tokens.expiresAt, sql`now()`)),
            parentsLive,
          ),
        );
      if (!subject || subject.maxUses !== null) return;
      const until = soon();
      const ends = subject.expiresAt && subject.expiresAt < until ? subject.expiresAt : until;
      return forPerson(tx, subject.principalId, "oauthApps.exchange", async () => ({
        ...(await access(tx, subject, narrowed(subject.limits, scopes), ends)),
        exchanged: true,
      }));
    });
    return made ? answer(made) : refused();
  }
  return wrong("unsupported_grant_type", "This way to get a token is not known.");
}
