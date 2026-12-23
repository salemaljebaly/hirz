import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { contract } from "@hirz/contracts";
import { hashToken, newToken } from "@hirz/crypto";
import { agentCodes, inOrganization, tokens } from "@hirz/db";
import { organizationActions, projectActions, type Rule } from "@hirz/permissions";
import { and, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { Context as Http } from "hono";
import { z } from "zod";
import { personById, standing } from "../core/access";
import { record } from "../core/audit";
import type { Actor, Context } from "../core/context";
import { cutOffLeases } from "../core/cut-off";
import { done, notFound, Refusal } from "../core/errors";
import { limit } from "../core/limits";
import type { Api, Vars } from "../core/server";
import { appToken } from "./oauth-apps";
import { hintOf } from "./tokens";

const reading = [...Object.keys(organizationActions), ...Object.keys(projectActions)].filter((action) =>
  /\.(read|list|use|verify)$/.test(action),
);
/** Everything that hands out a value or uses one in the agent's place. */
const values = ["secrets.read", "dynamic.lease", "sessions.start", "keys.decrypt", "keys.sign"];
/** What the person allows, as rules that only ever take away. */
export const limitsOf = (may: { values: boolean; changes: boolean }): Rule[] => [
  { effect: "allow", actions: may.changes ? ["*"] : reading },
  ...(may.values ? [] : [{ effect: "deny" as const, actions: values }]),
];
const show = (row: typeof tokens.$inferSelect) => ({
  id: row.id,
  name: row.name,
  hint: row.hint,
  values: !row.limits?.some((rule) => rule.effect === "deny"),
  changes: !!row.limits?.some((rule) => rule.actions.includes("*")),
  createdAt: row.createdAt.toISOString(),
  expiresAt: row.expiresAt?.toISOString() ?? null,
  lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
});
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000);
const loopback = (url: URL) => ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
const never = new Set(["javascript:", "data:", "file:", "blob:", "vbscript:", "about:", "ws:", "wss:", "ftp:"]);

/** Only an address that leads back to a program: https, this computer, or the program's own scheme. */
function returnAddress(text: string): URL | undefined {
  if (!URL.canParse(text)) return;
  const url = new URL(text);
  if (never.has(url.protocol) || url.hash || url.username || url.password) return;
  if (url.protocol === "http:" && !loopback(url)) return;
  return url;
}
/** A program on this computer listens on whatever port is free, so for it the port does not count. */
function sameAddress(registered: string, asked: string) {
  if (registered === asked) return true;
  const [a, b] = [returnAddress(registered), returnAddress(asked)];
  if (!a || !b || a.protocol !== "http:" || !loopback(a)) return false;
  a.port = b.port;
  return a.href === b.href;
}

export function agentsModule(api: Api) {
  const { services } = api;
  const { HIRZ_URL: site, HIRZ_SESSION_SECRET: key } = services.settings;
  const sign = (text: string) => createHmac("sha256", key).update(`hirz/oauth-client/v1/${text}`).digest("base64url");
  const Client = z.object({ name: z.string(), addresses: z.array(z.string()) });
  /** The id carries what the program said about itself, signed. Anybody may register, so nothing is stored. */
  const readClient = (id: string) => {
    const [text = "", signature = ""] = id.split(".");
    const [given, right] = [Buffer.from(signature), Buffer.from(sign(text))];
    if (given.length !== right.length || !timingSafeEqual(given, right)) return;
    return Client.parse(JSON.parse(Buffer.from(text, "base64url").toString()));
  };
  const check = (request: { client_id: string; redirect_uri: string; resource?: string | undefined }) => {
    const client = readClient(request.client_id);
    const address = returnAddress(request.redirect_uri);
    if (!client || !address || !client.addresses.some((known) => sameAddress(known, request.redirect_uri)))
      throw new Refusal("invalid_request", "This program is not known here, or it asks to return to another address.");
    if (request.resource && new URL(request.resource).href.replace(/\/$/, "") !== `${site}/mcp`)
      throw new Refusal("invalid_request", "This request is for another server.");
    return { client, address };
  };
  const asSelf = (ctx: Context) => {
    if (!ctx.actor.sessionId || ctx.actor.assumedBy)
      throw new Refusal("not_allowed", "Connect agents signed in to the dashboard as yourself.");
  };
  const mine = (ctx: Context) =>
    and(eq(tokens.kind, "agent"), eq(tokens.principalId, ctx.actor.principal.id), isNull(tokens.revokedAt));

  api.group("agents", contract.agents, {
    list: async (ctx) => {
      const live = and(mine(ctx), gt(tokens.expiresAt, sql`now()`));
      return { items: (await ctx.tx.select().from(tokens).where(live).orderBy(desc(tokens.id))).map(show) };
    },
    create: async (ctx, { body }) => {
      asSelf(ctx);
      const token = newToken("hza");
      const [row] = await ctx.tx
        .insert(tokens)
        .values({
          orgId: ctx.org.id,
          kind: "agent",
          principalKind: "user",
          principalId: ctx.actor.id,
          name: body.name,
          hash: hashToken(token),
          hint: hintOf(token),
          limits: limitsOf(body),
          expiresAt: inDays(body.days),
        })
        .returning();
      ctx.note({ target: body.name, values: body.values, changes: body.changes });
      return { ...show(row!), token };
    },
    look: async (_, { query }) => {
      const { client, address } = check(query);
      const web = /^https?:$/.test(address.protocol);
      return { name: client.name, returnsTo: web ? address.host : address.protocol, local: !web || loopback(address) };
    },
    approve: async (ctx, { body: { request, ...body } }) => {
      asSelf(ctx);
      const { client, address } = check(request);
      const code = newToken("hzc");
      await services.system.insert(agentCodes).values({
        hash: hashToken(code),
        organizationId: ctx.org.id,
        userId: ctx.actor.id,
        name: client.name,
        clientId: request.client_id,
        redirectUri: request.redirect_uri,
        challenge: request.code_challenge,
        limits: limitsOf(body),
        days: body.days,
        expiresAt: new Date(Date.now() + 120_000),
      });
      address.searchParams.set("code", code);
      if (request.state !== undefined) address.searchParams.set("state", request.state);
      address.searchParams.set("iss", site);
      ctx.note({ target: client.name, values: body.values, changes: body.changes });
      return { redirect: address.href };
    },
    revoke: async (ctx, { params }) => {
      const [gone] = await ctx.tx
        .update(tokens)
        .set({ revokedAt: new Date() })
        .where(and(mine(ctx), eq(tokens.id, params.agent)))
        .returning();
      if (!gone) throw notFound("The agent");
      await cutOffLeases(ctx.services, ctx.tx);
      ctx.note({ target: gone.name });
      return done;
    },
  });

  // From here on the names and shapes are those of OAuth 2.1, because other people's programs read them.
  const resource = { resource: `${site}/mcp`, authorization_servers: [site], bearer_methods_supported: ["header"] };
  for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"])
    api.http.get(path, (c) => c.json({ ...resource, resource_name: "Hirz" }));
  api.http.get("/.well-known/oauth-authorization-server", (c) =>
    c.json({
      issuer: site,
      authorization_endpoint: `${site}/connect`,
      token_endpoint: `${site}/oauth/token`,
      registration_endpoint: `${site}/oauth/register`,
      revocation_endpoint: `${site}/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      authorization_response_iss_parameter_supported: true,
    }),
  );
  const wrong = (c: Http<Vars>, error: string, error_description: string) => c.json({ error, error_description }, 400);

  api.http.post("/oauth/register", async (c) => {
    await limit(services.system, `oauth-register/${c.get("info").ip}`, 30, 3600);
    const body = z
      .object({
        client_name: z.string().trim().max(100).optional(),
        redirect_uris: z.array(z.string().max(500)).min(1).max(10),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return wrong(c, "invalid_client_metadata", "redirect_uris is needed.");
    const { client_name, redirect_uris } = body.data;
    if (!redirect_uris.every(returnAddress))
      return wrong(c, "invalid_redirect_uri", "Use https, this computer, or a scheme of your own.");
    const text = Buffer.from(
      JSON.stringify({ name: client_name || "Agent", addresses: redirect_uris } satisfies z.infer<typeof Client>),
    ).toString("base64url");
    return c.json(
      {
        client_id: `${text}.${sign(text)}`,
        client_name: client_name || "Agent",
        redirect_uris,
        grant_types: ["authorization_code"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
      201,
    );
  });

  api.http.post("/oauth/token", async (c) => {
    const { ip, id } = c.get("info");
    const form = (await c.req.parseBody()) as Record<string, string>;
    // One server of the customer asks for all its people, so it has a limit of its own.
    const forApp = await appToken(api, c, form);
    if (forApp) return forApp;
    await limit(services.system, `oauth-token/${ip}`, 60, 600);
    if (form.grant_type !== "authorization_code") return wrong(c, "unsupported_grant_type", "Only authorization_code.");
    const refused = () => wrong(c, "invalid_grant", "This code is not valid, or it was used.");
    // Taken away before it is checked, so a wrong guess also ends it.
    const [row] = await services.system
      .delete(agentCodes)
      .where(eq(agentCodes.hash, hashToken(String(form.code))))
      .returning();
    if (!row || row.expiresAt < new Date()) return refused();
    const challenge = createHash("sha256").update(String(form.code_verifier)).digest("base64url");
    if (row.clientId !== form.client_id || row.redirectUri !== form.redirect_uri || row.challenge !== challenge)
      return refused();
    const person = await personById(services.system, row.userId);
    if (!person) return refused();
    const token = newToken("hza");
    const actor: Actor = {
      kind: "user",
      principal: { kind: "user", id: person.id },
      ...person,
      limits: null,
    };
    const made = await inOrganization(services.app, row.organizationId, async (tx) => {
      const own = await standing(tx, actor);
      if (!own) return false;
      await tx.insert(tokens).values({
        orgId: own.org.id,
        kind: "agent",
        principalKind: "user",
        principalId: person.id,
        name: row.name,
        hash: hashToken(token),
        hint: hintOf(token),
        limits: row.limits,
        expiresAt: inDays(row.days),
      });
      await record(tx, {
        orgId: own.org.id,
        actor,
        action: "agents.create",
        outcome: "allowed",
        target: row.name,
        projectId: undefined,
        ip,
        client: c.req.header("user-agent") ?? null,
        requestId: id,
        details: {},
      });
      return true;
    });
    if (!made) return refused();
    return c.json({ access_token: token, token_type: "Bearer", expires_in: row.days * 86_400 });
  });

  // The answer is the same whether the token existed or not.
  api.http.post("/oauth/revoke", async (c) => {
    const { token } = (await c.req.parseBody()) as Record<string, string>;
    await services.system
      .update(tokens)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(tokens.hash, hashToken(String(token))),
          inArray(tokens.kind, ["agent", "oauth", "refresh"]),
          isNull(tokens.revokedAt),
        ),
      );
    await cutOffLeases(services, services.system);
    return c.json({});
  });
}
