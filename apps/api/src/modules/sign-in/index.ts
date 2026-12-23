import { randomBytes } from "node:crypto";
import { type Answer, contract, type SignInKind, type SignInSettings, signInSettings } from "@hirz/contracts";
import { hashToken, sha256 } from "@hirz/crypto";
import { domains, inOrganization, signInConnections, signInRequests, type Transaction, usedProofs } from "@hirz/db";
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { Context as Http } from "hono";
import { z } from "zod";
import { personById } from "../../core/access";
import { record } from "../../core/audit";
import { allowPassword, ssoDomain } from "../../core/auth";
import type { Actor, Context } from "../../core/context";
import { askDirectory, listed } from "../../core/directory";
import { done, notFound, Refusal } from "../../core/errors";
import { mayGive, mayHandOver, organizationRole } from "../../core/give";
import { keepHidden, openHidden, readSettingsOf, sealHidden, split } from "../../core/hidden";
import { limit } from "../../core/limits";
import { WrongProof, wrong } from "../../core/proofs";
import { type Api, open, type Vars } from "../../core/server";
import { runsServer } from "../../core/server-people";
import { groupOf } from "../groups";
import { findTxt } from "./dns";
import { finishOidc, startOidc } from "./oidc";
import { type Arrival, arrive, type Connection, domainOf } from "./people";
import { finishSaml, type SamlPlace, samlMetadata, startSaml } from "./saml";

type Domain = typeof domains.$inferSelect;
const cookie = "hirz.sign-in";
const showDomain = (row: Domain): Answer<typeof contract.signIn.addDomain> => ({
  id: row.id,
  domain: row.domain,
  record: { name: `_hirz.${row.domain}`, value: `hirz-verification=${row.challenge}` },
  verified: !!row.verifiedAt,
  enforced: row.enforceSso === "on",
  recoveryCodes: row.recovery.length,
  createdAt: row.createdAt.toISOString(),
});
/** Only a path of our own, so nobody is led away after signing in. */
const ownPath = (text: string | null | undefined) =>
  text && /^\/(?![/\\])[^\\\r\n]*$/.test(text) ? text.slice(0, 1000) : "/";

export function signInModule(api: Api) {
  const { services } = api;
  const site = services.settings.HIRZ_URL;
  const secure = site.startsWith("https://");
  const callback = `${site}/sso/callback`;
  const placeOf = (id: string): SamlPlace => ({
    callback: `${site}/sso/${id}/acs`,
    entity: `${site}/sso/${id}/metadata`,
  });
  const show = (row: Connection): Answer<typeof contract.signIn.create> => ({
    id: row.id,
    kind: row.kind,
    name: row.name,
    settings: row.settings,
    hasSecret: !!row.sealed,
    role: row.role,
    groups: row.groups,
    disabled: !!row.disabledAt,
    addresses: {
      callback: row.kind === "saml" ? placeOf(row.id).callback : callback,
      entity: placeOf(row.id).entity,
      start: `${site}/sso/${row.id}/start`,
    },
    createdAt: row.createdAt.toISOString(),
  });
  const connectionOf = async (tx: Transaction, id: string) => {
    const [row] = await tx
      .select()
      .from(signInConnections)
      .where(sql`${signInConnections.id}::text = ${id}`)
      .for("update");
    if (!row) throw notFound("The connection");
    return row;
  };
  const domainRow = async (ctx: Context, id: string) => {
    const [row] = await ctx.tx.select().from(domains).where(sql`${domains.id}::text = ${id}`).for("update");
    if (!row) throw notFound("The domain");
    return row;
  };
  const settingsOf = async <K extends SignInKind>(row: Connection) =>
    signInSettings[row.kind].parse({
      ...row.settings,
      ...(await inOrganization(services.app, row.orgId, (tx) => openHidden(services, tx, row.orgId, row))),
    }) as SignInSettings<K>;
  /** The outside system will decide who gets the role and the groups, so whoever sets it up needs them all. */
  const mayMap = async (ctx: Context, role: string, map: Connection["groups"]) => {
    mayGive(ctx, (await organizationRole(ctx.tx, role)).rules, "organization");
    for (const { group } of map) {
      const { row } = await groupOf(ctx, group);
      if (row.externalId) throw new Refusal("protected", "Another system decides who is in this group.");
      await mayHandOver(ctx, { kind: "group", id: row.id, role: row.role });
    }
  };

  api.group("signIn", contract.signIn, {
    find: open(async (ctx, { body }) => {
      await limit(services.system, `sign-in-find/${ctx.request.ip}`, 60, 600);
      const rows = await services.system
        .select({ connection: signInConnections, enforced: domains.enforceSso })
        .from(domains)
        .innerJoin(
          signInConnections,
          and(eq(signInConnections.orgId, domains.orgId), isNull(signInConnections.disabledAt)),
        )
        .where(and(eq(domains.domain, domainOf(body.email)), isNotNull(domains.verifiedAt)))
        .orderBy(asc(signInConnections.name));
      return {
        connections: rows.map(({ connection: { id, name, kind } }) => ({ id, name, kind })),
        enforced: rows[0]?.enforced === "on",
      };
    }),
    recover: open(async (ctx, { body }) => {
      await limit(services.system, `recover/${ctx.request.ip}`, 10, 3600);
      await limit(services.system, `recover/${body.email.toLowerCase()}`, 10, 3600);
      const hash = hashToken(body.code.replace(/[\s-]/g, "").toLowerCase());
      const refusal = new Refusal("not_allowed", "This code does not work for this address.");
      const row = await ssoDomain(services.system, body.email);
      if (!row) throw refusal;
      const { rows } = await services.system.execute<{ id: string }>(sql`
        select u.id::text as id from auth."user" u join members m on m.user_id = u.id::text
        where lower(u.email) = ${body.email.toLowerCase()} and m.org_id = ${row.orgId} and m.role = 'owner' and m.suspended_at is null`);
      if (!rows[0]) throw refusal;
      // The code goes away in the statement that finds it.
      const used = await services.system.execute(
        sql`update domains set recovery = array_remove(recovery, ${hash}) where id = ${row.id} and ${hash} = any(recovery)`,
      );
      if (!used.rowCount) throw refusal;
      await allowPassword(services.system, body.email);
      await write(row.orgId, rows[0].id, ctx.request, "signIn.recover", "allowed", {});
      return done;
    }),
    connections: async (ctx) => ({
      items: (await ctx.tx.select().from(signInConnections).orderBy(asc(signInConnections.name))).map(show),
    }),
    create: async (ctx, { body: { settings, ...body } }) => {
      await mayMap(ctx, body.role, body.groups);
      const id = Bun.randomUUIDv7();
      const { shown, hidden } = split(signInSettings[body.kind], readSettingsOf(signInSettings[body.kind], settings));
      const sealed = await sealHidden(services, ctx.tx, ctx.org.id, id, hidden);
      const [row] = await ctx.tx
        .insert(signInConnections)
        .values({ id, orgId: ctx.org.id, ...body, settings: shown, sealed })
        .returning();
      ctx.note({ target: body.name, kind: body.kind, settings: shown, role: body.role });
      return show(row!);
    },
    update: async (ctx, { params, body: { settings, disabled, ...body } }) => {
      const old = await connectionOf(ctx.tx, params.connection);
      await mayMap(ctx, body.role ?? old.role, body.groups ?? old.groups);
      const type = signInSettings[old.kind];
      let next: Pick<Connection, "settings" | "sealed"> | undefined;
      if (settings) {
        const hiddenNow = await openHidden(services, ctx.tx, ctx.org.id, old);
        const { shown, hidden } = split(
          type,
          readSettingsOf(type, keepHidden(type, old.settings, hiddenNow, settings)),
        );
        next = { settings: shown, sealed: await sealHidden(services, ctx.tx, ctx.org.id, old.id, hidden) };
      }
      const [row] = await ctx.tx
        .update(signInConnections)
        .set({ ...body, ...next, ...(disabled !== undefined && { disabledAt: disabled ? new Date() : null }) })
        .where(eq(signInConnections.id, old.id))
        .returning();
      if (disabled) await needAWay(ctx.tx);
      ctx.note({ target: old.name, ...body, disabled, settings: next?.settings });
      return show(row!);
    },
    delete: async (ctx, { params }) => {
      const old = await connectionOf(ctx.tx, params.connection);
      await ctx.tx.delete(signInConnections).where(eq(signInConnections.id, old.id));
      await needAWay(ctx.tx);
      ctx.note({ target: old.name });
      return done;
    },
    domains: async (ctx) => ({
      items: (await ctx.tx.select().from(domains).orderBy(asc(domains.domain))).map(showDomain),
    }),
    addDomain: async (ctx, { body }) => {
      const [row] = await ctx.tx
        .insert(domains)
        .values({ orgId: ctx.org.id, domain: body.domain, challenge: randomBytes(24).toString("base64url") })
        .returning();
      ctx.note({ target: body.domain });
      return showDomain(row!);
    },
    verifyDomain: async (ctx, { params }) => {
      const row = await domainRow(ctx, params.domain);
      ctx.note({ target: row.domain });
      if (row.verifiedAt) return showDomain(row);
      const { name, value } = showDomain(row).record;
      // Whoever runs the server named these domains, so only they can take one without a proof.
      const known =
        services.settings.HIRZ_OWN_DOMAINS.includes(row.domain) &&
        !!ctx.actor.sessionId &&
        !ctx.actor.assumedBy &&
        (await runsServer(services.system, ctx.actor.id));
      if (!known && !(await findTxt(services, name)).includes(value))
        throw new Refusal("not_allowed", `The TXT record of ${name} is not there yet. It can take an hour.`, { name });
      const [taken] = await services.system
        .select({ id: domains.id })
        .from(domains)
        .where(and(eq(domains.domain, row.domain), isNotNull(domains.verifiedAt)));
      if (taken) throw new Refusal("in_use", "Another organisation has already verified this domain.");
      const [next] = await ctx.tx
        .update(domains)
        .set({ verifiedAt: new Date() })
        .where(eq(domains.id, row.id))
        .returning();
      return showDomain(next!);
    },
    enforce: async (ctx, { params, body }) => {
      const row = await domainRow(ctx, params.domain);
      ctx.note({ target: row.domain, on: body.on });
      if (!ctx.can("organization.delete")) throw new Refusal("not_allowed", "Only an owner decides this.");
      if (body.on && !row.verifiedAt) throw new Refusal("invalid_request", "Verify the domain first.");
      const codes = body.on
        ? Array.from({ length: 8 }, () =>
            randomBytes(10)
              .toString("hex")
              .replace(/(.{5})(?=.)/g, "$1-"),
          )
        : [];
      const [next] = await ctx.tx
        .update(domains)
        .set({ enforceSso: body.on ? "on" : "off", recovery: codes.map((c) => hashToken(c.replaceAll("-", ""))) })
        .where(eq(domains.id, row.id))
        .returning();
      if (body.on) {
        await needAWay(ctx.tx);
        // Whoever came in another way signs in again. Whoever turns this on stays, to see that it works.
        ctx.after(async () => {
          await services.system.execute(sql`
            delete from auth."session" s using auth."user" u where u.id = s."userId" and s.via is null
              and lower(split_part(u.email, '@', 2)) = ${row.domain} and s.id::text <> ${ctx.actor.sessionId ?? ""}`);
        });
      }
      return { domain: showDomain(next!), recoveryCodes: codes };
    },
    removeDomain: async (ctx, { params }) => {
      const row = await domainRow(ctx, params.domain);
      if (row.enforceSso === "on") throw new Refusal("protected", "Stop asking for single sign-on first.");
      await ctx.tx.delete(domains).where(eq(domains.id, row.id));
      ctx.note({ target: row.domain });
      return done;
    },
  });
  /** With enforcement on, taking the last connection away would lock everybody out. */
  async function needAWay(tx: Transaction) {
    const [on] = await tx.select({ id: domains.id }).from(domains).where(eq(domains.enforceSso, "on"));
    const [left] = await tx
      .select({ id: signInConnections.id })
      .from(signInConnections)
      .where(isNull(signInConnections.disabledAt));
    if (on && !left)
      throw new Refusal(
        "protected",
        "A domain lets people in through single sign-on only, so one connection has to work.",
      );
  }

  type Who = { ip: string; client: string | null; id: string };
  async function write(
    orgId: string,
    userId: string | null,
    who: Who,
    action: string,
    outcome: "allowed" | "refused",
    details: Record<string, unknown>,
  ) {
    const person = userId ? await personById(services.system, userId) : undefined;
    const actor: Actor = {
      kind: "user",
      principal: { kind: "user", id: userId ?? "unknown" },
      id: userId ?? "unknown",
      name: person?.name ?? "—",
      email: person?.email ?? null,
      secondFactor: null,
      limits: null,
    };
    await inOrganization(services.app, orgId, (tx) =>
      record(tx, {
        orgId,
        actor,
        action,
        outcome,
        target: person?.email,
        projectId: undefined,
        ip: who.ip,
        client: who.client,
        requestId: who.id,
        details,
      }),
    );
  }

  const whoOf = (c: Http<Vars>): Who => ({ ...c.get("info"), client: c.req.header("user-agent") ?? null });
  const live = async (id: string) => {
    const [row] = await services.system
      .select()
      .from(signInConnections)
      .where(sql`${signInConnections.id}::text = ${id}`);
    return row && !row.disabledAt ? row : undefined;
  };
  const setCookie = (c: Http<Vars>, value: string, seconds: number) =>
    c.header(
      "set-cookie",
      `${cookie}=${value}; Path=/sso; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure ? "; Secure" : ""}`,
      { append: true },
    );
  const browserOf = (c: Http<Vars>) =>
    new RegExp(`(?:^|; )${cookie}=([\\w-]+)`).exec(c.req.header("cookie") ?? "")?.[1];
  /** The reason is written down for administrators. The person reads a sentence that gives nothing away. */
  const failed = async (c: Http<Vars>, connection: Connection | undefined, error: unknown) => {
    if (!(error instanceof WrongProof) && !(error instanceof Refusal))
      services.log.error("A sign-in failed", { error });
    if (connection)
      await write(connection.orgId, null, whoOf(c), "signIn.enter", "refused", {
        connection: connection.name,
        reason: error instanceof Error ? error.message : "failed",
      });
    return c.redirect(`${site}/sign-in?problem=sso`, 303);
  };
  /** From here on the person is known: a session starts, and the browser goes on. */
  async function enter(c: Http<Vars>, connection: Connection, arrival: Arrival, once?: string) {
    const { orgId } = connection;
    const userId = await inOrganization(services.app, orgId, async (tx) => {
      if (once) {
        const expiresAt = new Date(Date.now() + 3_600_000);
        const first = await tx
          .insert(usedProofs)
          .values({ orgId, hash: sha256(`${connection.id}/${once}`), address: "", expiresAt })
          .onConflictDoNothing();
        if (!first.rowCount) wrong("This answer was already used.");
      }
      return arrive(tx, services, connection, arrival);
    });
    const response = await services.auth.api.enter({
      body: { userId, organizationId: orgId, via: connection.id, home: orgId },
      headers: c.req.raw.headers,
      asResponse: true,
    });
    for (const line of response.headers.getSetCookie()) c.header("set-cookie", line, { append: true });
    await write(orgId, userId, whoOf(c), "signIn.enter", "allowed", { connection: connection.name });
  }
  const take = async (state: string | undefined) => {
    if (!state) return;
    const [row] = await services.system
      .delete(signInRequests)
      .where(eq(signInRequests.state, hashToken(state)))
      .returning();
    return row && row.expiresAt > new Date() ? row : undefined;
  };
  const keep = async (
    connection: Connection,
    state: string,
    browser: string,
    details: Record<string, string>,
    to: string,
  ) =>
    services.system.insert(signInRequests).values({
      state: hashToken(state),
      connectionId: connection.id,
      browser: hashToken(browser),
      details,
      returnTo: to,
      expiresAt: new Date(Date.now() + 600_000),
    });
  const random = () => randomBytes(32).toString("base64url");

  api.http.get("/sso/callback", async (c) => {
    const answer = new URL(c.req.url).searchParams;
    const request = await take(answer.get("state") ?? undefined);
    const connection = request && (await live(request.connectionId));
    try {
      if (!request || connection?.kind !== "oidc") return wrong("Nobody here asked for this answer.");
      if (hashToken(browserOf(c) ?? "") !== request.browser) wrong("Another browser asked.");
      const settings = await settingsOf<"oidc">(connection);
      await enter(c, connection, await finishOidc(settings, services.send, callback, request.details, answer));
      setCookie(c, "", 0);
      return c.redirect(`${site}${request.returnTo}`, 303);
    } catch (error) {
      return failed(c, connection, error);
    }
  });
  /**
   * The provider's page sends the browser here with a form, and then a browser
   * keeps our cookie back. So the answer is checked, put aside, and picked up
   * one step later by the browser that asked.
   */
  api.http.post("/sso/:connection/acs", async (c) => {
    const connection = await live(c.req.param("connection"));
    try {
      if (connection?.kind !== "saml") return wrong("There is no such connection.");
      const form = (await c.req.parseBody()) as Record<string, string>;
      const request = await take(form.RelayState);
      if (request && request.connectionId !== connection.id) wrong("The answer is for another connection.");
      const { arrival, assertion } = await finishSaml(
        await settingsOf<"saml">(connection),
        placeOf(connection.id),
        String(form.SAMLResponse ?? ""),
        request?.details.id,
      );
      if (!request) {
        await enter(c, connection, arrival, assertion);
        return c.redirect(site, 303);
      }
      const ticket = random();
      await services.system.insert(signInRequests).values({
        ...request,
        state: hashToken(ticket),
        details: { arrival: JSON.stringify(arrival), assertion },
        expiresAt: new Date(Date.now() + 60_000),
      });
      return c.redirect(`${site}/sso/finish?ticket=${ticket}`, 303);
    } catch (error) {
      return failed(c, connection, error);
    }
  });
  api.http.get("/sso/finish", async (c) => {
    const request = await take(c.req.query("ticket"));
    const connection = request && (await live(request.connectionId));
    try {
      if (!request?.details.arrival || !connection) return wrong("Nobody here asked for this answer.");
      if (hashToken(browserOf(c) ?? "") !== request.browser) wrong("Another browser asked.");
      await enter(c, connection, JSON.parse(request.details.arrival) as Arrival, request.details.assertion);
      setCookie(c, "", 0);
      return c.redirect(`${site}${request.returnTo}`, 303);
    } catch (error) {
      return failed(c, connection, error);
    }
  });
  api.http.get("/sso/:connection/start", async (c) => {
    const connection = await live(c.req.param("connection"));
    await limit(services.system, `sso-start/${c.get("info").ip}`, 100, 600);
    try {
      if (!connection) return wrong("There is no such connection.");
      const to = ownPath(c.req.query("next"));
      if (connection.kind === "ldap")
        return c.redirect(`${site}/sign-in/directory?connection=${connection.id}&next=${encodeURIComponent(to)}`, 303);
      const [state, browser] = [random(), random()];
      const { url, details } =
        connection.kind === "oidc"
          ? await startOidc(await settingsOf<"oidc">(connection), services.send, callback, state)
          : await startSaml(await settingsOf<"saml">(connection), placeOf(connection.id), state);
      await keep(connection, state, browser, details, to);
      setCookie(c, browser, 600);
      return c.redirect(url, 303);
    } catch (error) {
      return failed(c, connection, error);
    }
  });
  api.http.get("/sso/:connection/metadata", async (c) => {
    const connection = await live(c.req.param("connection"));
    if (connection?.kind !== "saml") throw notFound("The connection");
    c.header("content-type", "application/samlmetadata+xml");
    return c.body(samlMetadata(await settingsOf<"saml">(connection), placeOf(connection.id)));
  });
  api.http.post("/sso/:connection/directory", async (c) => {
    if (c.req.header("origin") !== new URL(site).origin)
      throw new Refusal("not_allowed", "This request did not come from the dashboard.");
    const { ip } = c.get("info");
    const given = z.object({ user: z.string().max(320), password: z.string().max(1000) });
    const { data } = given.safeParse(await c.req.json().catch(() => ({})));
    if (!data) throw new Refusal("invalid_request", "Send a name and a password.");
    const { user, password } = data;
    const connection = await live(c.req.param("connection"));
    if (connection?.kind !== "ldap") throw notFound("The connection");
    await limit(services.system, `directory/${ip}`, 30, 600);
    await limit(services.system, `directory/${connection.id}/${sha256(user.trim().toLowerCase())}`, 10, 900);
    try {
      const settings = await settingsOf<"ldap">(connection);
      const { groupBase, groupFilter } = settings;
      const found = await askDirectory(
        services.settings,
        settings,
        user,
        password,
        groupBase ? { base: groupBase, filter: groupFilter } : undefined,
      );
      if (!found) return wrong("The directory does not know this name with this password.");
      const { entry } = found;
      await enter(c, connection, {
        subject: listed(entry.entryUUID ?? entry.objectGUID)[0] ?? found.dn.toLowerCase(),
        email: listed(entry[settings.emailAttribute])[0] ?? "",
        name: listed(entry[settings.nameAttribute])[0] ?? "",
        groups: found.groups.flatMap((g) => [g.dn, g.name]),
      });
      return c.json({ done: true });
    } catch (error) {
      if (error instanceof Refusal) throw error;
      await failed(c, connection, error);
      throw new Refusal("not_signed_in", "This name and password do not fit.");
    }
  });
}
