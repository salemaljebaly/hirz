import { type AnswerInput, contract } from "@hirz/contracts";
import { hashToken, newToken } from "@hirz/crypto";
import {
  groups,
  inOrganization,
  invitations,
  machines,
  members,
  organizations,
  roles,
  type Transaction,
} from "@hirz/db";
import {
  can,
  organizationActions,
  organizationRoles,
  placedActions,
  projectActions,
  projectRoles,
  type Rule,
} from "@hirz/permissions";
import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { allowed, standing } from "../core/access";
import { record } from "../core/audit";
import type { Actor, Context, OpenContextWithActor, Organization } from "../core/context";
import { cutOffLeases } from "../core/cut-off";
import { done, notFound, Refusal } from "../core/errors";
import { mayGive, mayHandOver, organizationRole } from "../core/give";
import { type Api, open } from "../core/server";
import { slugFor } from "../core/slug";

type Shown = AnswerInput<typeof contract.organizations.create>;
export const showOrganization = (row: Organization): Shown => ({
  ...row,
  createdAt: row.createdAt.toISOString(),
});

const signedIn = (ctx: { actor: Actor | null }) => {
  if (!ctx.actor) throw new Refusal("not_signed_in", "Sign in first.");
  return ctx.actor;
};
/** Choosing where to work belongs to a person in a browser, not to a token. */
const inBrowser = (ctx: { actor: Actor | null }) => {
  const actor = signedIn(ctx);
  if (!actor.sessionId || actor.assumedBy)
    throw new Refusal("not_allowed", "Do this signed in to the dashboard as yourself.");
  return { ...actor, sessionId: actor.sessionId };
};

const orgActions = Object.keys(organizationActions);
const allActions = [...orgActions, ...Object.keys(projectActions)];
/** Holds the organisation still while owners are counted, so two owners cannot remove each other. */
export async function keepAnOwner(tx: Transaction, exceptMember: string) {
  await tx.select({ id: organizations.id }).from(organizations).for("update");
  const [left] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(members)
    .where(and(eq(members.role, "owner"), isNull(members.suspendedAt), sql`${members.id} <> ${exceptMember}`));
  if (!left?.n) throw new Refusal("protected", "An organisation needs an owner. Make somebody else an owner first.");
}

const memberColumns = {
  id: members.id,
  userId: members.userId,
  role: members.role,
  attributes: members.attributes,
  suspendedAt: members.suspendedAt,
  createdAt: members.createdAt,
  name: sql<string>`person.name`,
  email: sql<string>`person.email`,
  secondFactor: sql<boolean>`coalesce(person."twoFactorEnabled", false)`,
};
const memberQuery = (tx: Transaction) =>
  tx
    .select(memberColumns)
    .from(members)
    .innerJoin(sql`auth."user" as person`, sql`person.id::text = ${members.userId}`)
    .$dynamic();
type MemberRow = Awaited<ReturnType<typeof memberQuery>>[number];
const showMember = ({ suspendedAt, createdAt, ...row }: MemberRow) => ({
  ...row,
  suspended: !!suspendedAt,
  createdAt: createdAt.toISOString(),
});
async function member(tx: Transaction, id: string) {
  const [row] = await memberQuery(tx).where(eq(members.id, id));
  if (!row) throw notFound("The member");
  return row;
}

export async function createOrganization(
  ctx: Pick<OpenContextWithActor, "services">,
  input: { name: string; timeZone: string; parentId: string | null },
  owner: Actor,
) {
  const { services } = ctx;
  return services.system.transaction(async (tx) => {
    const slug = await slugFor(input.name, async (candidate) => {
      const [taken] = await tx
        .select({ id: organizations.id })
        .from(organizations)
        .where(eq(organizations.slug, candidate));
      return !!taken;
    });
    const [org] = await tx
      .insert(organizations)
      .values({ name: input.name, slug, timeZone: input.timeZone, parentId: input.parentId })
      .returning();
    await services.keys.startOrganization(tx, org!.id);
    await tx.insert(members).values({ orgId: org!.id, userId: owner.principal.id, role: "owner" });
    return org!;
  });
}

const enter = (ctx: OpenContextWithActor, sessionId: string, orgId: string | null) =>
  ctx.services.system.execute(sql`update auth.session set "organizationId" = ${orgId} where id::text = ${sessionId}`);

export function organizationsModule(api: Api) {
  api.group("organizations", contract.organizations, {
    signIn: open(async ({ services: { settings } }) => ({
      signUp: settings.HIRZ_SIGN_UP === "open",
      providers: [
        settings.GOOGLE_CLIENT_ID && ("google" as const),
        settings.GITHUB_CLIENT_ID && ("github" as const),
        settings.GITLAB_CLIENT_ID && ("gitlab" as const),
      ].filter((v) => !!v),
    })),
    session: open(async (ctx) => {
      const actor = signedIn(ctx);
      const nobody = {
        actor: {
          kind: actor.kind,
          id: actor.id,
          name: actor.name,
          email: actor.email,
          secondFactor: actor.secondFactor,
          assumedBy: actor.assumedBy ?? null,
        },
        organization: null,
        actions: [],
        needsSecondFactor: false,
      };
      if (!ctx.orgId) return nobody;
      return inOrganization(ctx.services.app, ctx.orgId, async (tx) => {
        const own = await standing(tx, actor);
        if (!own) return nobody;
        const { parentId } = own.org;
        const [inParent] = parentId
          ? await ctx.services.system
              .select({ id: members.id })
              .from(members)
              .where(
                and(eq(members.orgId, parentId), eq(members.userId, actor.principal.id), isNull(members.suspendedAt)),
              )
          : [];
        return {
          ...nobody,
          // As in the list: a parent somebody does not belong to stays unknown to them.
          organization: { ...showOrganization(own.org), parentId: inParent ? parentId : null },
          actions: orgActions.filter((a) => allowed(own.rules, actor.limits, a as "organization.read")),
          needsSecondFactor: !!own.org.settings.requireSecondFactor && actor.secondFactor === false,
        };
      });
    }),
    list: open(async (ctx) => {
      const actor = signedIn(ctx);
      const items = await ctx.services.system
        .select({
          id: organizations.id,
          name: organizations.name,
          slug: organizations.slug,
          parentId: organizations.parentId,
          role: members.role,
        })
        .from(members)
        .innerJoin(organizations, eq(organizations.id, members.orgId))
        .where(
          and(
            eq(members.userId, actor.principal.id),
            isNull(members.suspendedAt),
            actor.tokenId && ctx.orgId ? eq(organizations.id, ctx.orgId) : undefined,
          ),
        )
        .orderBy(asc(organizations.name));
      const mine = new Set(items.map((i) => i.id));
      // A parent somebody does not belong to stays unknown to them.
      return {
        items: items.map((i) => ({
          ...i,
          parentId: i.parentId && mine.has(i.parentId) ? i.parentId : null,
        })),
      };
    }),
    create: open(async (ctx, { body }) => {
      const actor = inBrowser(ctx);
      let parentId: string | null = null;
      if (body.parent) {
        if (!ctx.orgId) throw new Refusal("not_allowed", "Choose the parent organisation first.");
        const own = await inOrganization(ctx.services.app, ctx.orgId, (tx) => standing(tx, actor));
        if (!own || !can(own.rules, "organization.create-sub"))
          throw new Refusal("not_allowed", "You may not make sub-organisations here.");
        if (own.org.parentId) throw new Refusal("invalid_request", "A sub-organisation cannot have its own.");
        parentId = ctx.orgId;
      }
      const org = await createOrganization({ services: ctx.services }, { ...body, parentId }, actor);
      await enter(ctx as OpenContextWithActor, actor.sessionId, org.id);
      await record(ctx.services.system, {
        orgId: org.id,
        actor,
        action: "organizations.create",
        outcome: "allowed",
        target: org.name,
        ip: ctx.request.ip,
        client: ctx.request.client,
        requestId: ctx.request.id,
      });
      return showOrganization(org);
    }),
    subs: async (ctx) => {
      // A child is another tenant, so its name is read with the role that sees all, for this parent only.
      const { rows } = await ctx.services.system.execute<{ id: string; name: string; members: number; at: string }>(sql`
        select o.id, o.name, o.created_at as at, (select count(*)::int from members m where m.org_id = o.id) as members
        from organizations o where o.parent_id = ${ctx.org.id} order by o.name`);
      return { items: rows.map(({ at, ...row }) => ({ ...row, createdAt: new Date(at).toISOString() })) };
    },
    enter: open(async (ctx, { params }) => {
      const actor = inBrowser(ctx);
      const [found] = await ctx.services.system
        .select({ org: organizations })
        .from(members)
        .innerJoin(organizations, eq(organizations.id, members.orgId))
        .where(
          and(
            eq(members.userId, actor.id),
            isNull(members.suspendedAt),
            sql`${organizations.id}::text = ${params.organization}`,
          ),
        );
      if (!found) throw notFound("The organisation");
      await enter(ctx as OpenContextWithActor, actor.sessionId, found.org.id);
      return showOrganization(found.org);
    }),
    update: async (ctx, { body }) => {
      const { settings, ...rest } = body;
      if (settings?.allowedNetworks?.length) {
        const { inNetworks } = await import("@hirz/tunnel/network");
        if (!inNetworks(ctx.request.ip, settings.allowedNetworks)) {
          throw new Refusal("protected", "Your own network is not on this list, so you would lock yourself out.", {
            yours: ctx.request.ip,
          });
        }
      }
      if (settings?.requireSecondFactor && ctx.actor.secondFactor === false) {
        throw new Refusal("protected", "Set up your own second factor first, so you are not locked out.");
      }
      const [row] = await ctx.tx
        .update(organizations)
        .set({ ...rest, settings: { ...ctx.org.settings, ...settings } })
        .returning();
      ctx.note({ changed: Object.keys({ ...rest, ...settings }) });
      return showOrganization(row!);
    },
    members: async (ctx, { query }) => {
      const like = query.search && `%${query.search.replace(/[%_\\]/g, "\\$&")}%`;
      const rows = await memberQuery(ctx.tx)
        .where(
          and(
            query.after ? gt(members.id, query.after) : undefined,
            like ? sql`(person.name ilike ${like} or person.email ilike ${like})` : undefined,
          ),
        )
        .orderBy(asc(members.id))
        .limit(query.limit + 1);
      const items = rows.slice(0, query.limit);
      return {
        items: items.map(showMember),
        next: rows.length > query.limit ? items.at(-1)!.id : null,
      };
    },
    updateMember: async (ctx, { params, body }) => {
      const row = await member(ctx.tx, params.member);
      mayGive(ctx, (await organizationRole(ctx.tx, row.role)).rules, "organization");
      if (body.role) mayGive(ctx, (await organizationRole(ctx.tx, body.role)).rules, "organization");
      // Rules name attributes, so a new attribute can open a door.
      if (body.attributes)
        await mayHandOver(ctx, { kind: "user", id: row.userId, role: null, attributes: body.attributes });
      if (row.role === "owner" && ((body.role && body.role !== "owner") || body.suspended))
        await keepAnOwner(ctx.tx, row.id);
      const { suspended, ...rest } = body;
      await ctx.tx
        .update(members)
        .set({
          ...rest,
          ...(suspended !== undefined && { suspendedAt: suspended ? new Date() : null }),
        })
        .where(eq(members.id, row.id));
      if (suspended) await cutOffLeases(ctx.services, ctx.tx);
      ctx.note({ target: row.email, ...body });
      return showMember(await member(ctx.tx, row.id));
    },
    removeMember: async (ctx, { params }) => {
      const row = await member(ctx.tx, params.member);
      const leaving = row.userId === ctx.actor.principal.id;
      if (!leaving) {
        ctx.need("members.manage");
        mayGive(ctx, (await organizationRole(ctx.tx, row.role)).rules, "organization");
      }
      if (row.role === "owner") await keepAnOwner(ctx.tx, row.id);
      await forget(ctx, row.userId);
      await cutOffLeases(ctx.services, ctx.tx);
      ctx.note({ target: row.email, leaving });
      return done;
    },
    assumeMember: async (ctx, { params, body }) => {
      const actor = inBrowser(ctx);
      const row = await member(ctx.tx, params.member);
      if (row.userId === actor.id) throw new Refusal("invalid_request", "This is you.");
      await mayHandOver(ctx, { kind: "user", id: row.userId, role: row.role, attributes: row.attributes });
      await ctx.services.system.execute(
        sql`update auth.session set assuming = ${row.userId} where id::text = ${actor.sessionId}`,
      );
      ctx.note({ target: row.email, reason: body.reason });
      return done;
    },
    stopAssuming: open(async (ctx) => {
      const { sessionId } = signedIn(ctx);
      if (sessionId)
        await ctx.services.system.execute(sql`update auth.session set assuming = null where id::text = ${sessionId}`);
      return done;
    }),
    invitations: async (ctx) => {
      const rows = await ctx.tx
        .select()
        .from(invitations)
        .where(isNull(invitations.acceptedAt))
        .orderBy(asc(invitations.email));
      return { items: rows.map(showInvitation) };
    },
    invite: async (ctx, { body }) => {
      mayGive(ctx, (await organizationRole(ctx.tx, body.role)).rules, "organization");
      const [already] = await memberQuery(ctx.tx).where(sql`person.email = ${body.email}`);
      if (already) throw new Refusal("already_exists", "This person is already a member.");
      const token = newToken("hzi");
      const fresh = {
        role: body.role,
        tokenHash: hashToken(token),
        invitedBy: ctx.actor.name,
        expiresAt: new Date(Date.now() + 7 * 86_400_000),
      };
      const [row] = await ctx.tx
        .insert(invitations)
        .values({ orgId: ctx.org.id, email: body.email, ...fresh })
        .onConflictDoUpdate({
          target: [invitations.orgId, invitations.email],
          targetWhere: sql`accepted_at is null`,
          set: fresh,
        })
        .returning();
      const link = `${ctx.services.settings.HIRZ_URL}/invitation#${token}`;
      ctx.note({ target: body.email, role: body.role });
      ctx.after(() =>
        ctx.services
          .mail({
            to: body.email,
            subject: `${ctx.actor.name} invites you to ${ctx.org.name}`,
            text: `Open this link within seven days to join ${ctx.org.name} on Hirz:\n\n${link}`,
          })
          .catch((error) => ctx.services.log.error("An invitation could not be mailed", { error })),
      );
      return { ...showInvitation(row!), link };
    },
    cancelInvitation: async (ctx, { params }) => {
      const gone = await ctx.tx
        .delete(invitations)
        .where(and(eq(invitations.id, params.invitation), isNull(invitations.acceptedAt)))
        .returning();
      if (!gone[0]) throw notFound("The invitation");
      ctx.note({ target: gone[0].email });
      return done;
    },
    acceptInvitation: open(async (ctx, { body }) => {
      const actor = inBrowser(ctx);
      const org = await ctx.services.system.transaction(async (tx) => {
        const [found] = await tx
          .select()
          .from(invitations)
          .where(
            and(
              eq(invitations.tokenHash, hashToken(body.token)),
              isNull(invitations.acceptedAt),
              gt(invitations.expiresAt, sql`now()`),
            ),
          )
          .for("update");
        if (!found) throw notFound("The invitation, or it has ended. It");
        if (found.email !== actor.email?.toLowerCase())
          throw new Refusal("not_allowed", "This invitation is for another email address.");
        await tx
          .insert(members)
          .values({ orgId: found.orgId, userId: actor.id, role: found.role })
          .onConflictDoNothing();
        await tx.update(invitations).set({ acceptedAt: new Date() }).where(eq(invitations.id, found.id));
        const [row] = await tx.select().from(organizations).where(eq(organizations.id, found.orgId));
        await record(tx, {
          orgId: found.orgId,
          actor,
          action: "organizations.acceptInvitation",
          outcome: "allowed",
          target: found.email,
          ip: ctx.request.ip,
          client: ctx.request.client,
          requestId: ctx.request.id,
        });
        return row!;
      });
      await enter(ctx as OpenContextWithActor, actor.sessionId, org.id);
      return showOrganization(org);
    }),
    roles: async (ctx, { query }) => {
      const own = await ctx.tx.select().from(roles).orderBy(asc(roles.name));
      const builtIn = [
        ...organizationRoles.map((r) => ({ ...r, scope: "organization" as const })),
        ...projectRoles.map((r) => ({ ...r, scope: "project" as const })),
      ];
      const items = [
        ...builtIn.map((r) => ({ ...r, id: null, builtIn: true })),
        ...own.map((r) => ({ ...r, builtIn: false })),
      ];
      return { items: items.filter((r) => !query.scope || r.scope === query.scope) };
    },
    actions: async () => ({
      organization: organizationActions,
      project: projectActions,
      placed: [...placedActions],
    }),
    createRole: async (ctx, { body }) => {
      knownActions(body.rules);
      if ((body.scope === "organization" ? organizationRoles : projectRoles).some((r) => r.slug === body.slug))
        throw new Refusal("already_exists", "A built-in role has this name.");
      mayGive(ctx, body.rules, "organization");
      const [row] = await ctx.tx
        .insert(roles)
        .values({ orgId: ctx.org.id, ...body, rules: body.rules as Rule[] as never })
        .returning();
      ctx.note({ target: row!.slug, rules: body.rules });
      return { ...row!, builtIn: false };
    },
    updateRole: async (ctx, { params, body }) => {
      const [old] = await ctx.tx.select().from(roles).where(eq(roles.id, params.role)).for("update");
      if (!old) throw notFound("The role");
      if (body.rules) {
        knownActions(body.rules);
        mayGive(ctx, old.rules, "organization");
        mayGive(ctx, body.rules, "organization");
      }
      const [row] = await ctx.tx
        .update(roles)
        .set(body as never)
        .where(eq(roles.id, old.id))
        .returning();
      ctx.note({ target: old.slug, ...body });
      return { ...row!, builtIn: false };
    },
    deleteRole: async (ctx, { params }) => {
      const [row] = await ctx.tx.select().from(roles).where(eq(roles.id, params.role)).for("update");
      if (!row) throw notFound("The role");
      const { rows } = await ctx.tx.execute<{ used: boolean }>(
        row.scope === "organization"
          ? sql`select exists(select from ${members} where role = ${row.slug}) or exists(select from ${machines} where role = ${row.slug}) or exists(select from ${groups} where role = ${row.slug}) as used`
          : sql`select exists(select from grants where role = ${row.slug}) as used`,
      );
      if (rows[0]?.used) throw new Refusal("in_use", "Somebody still has this role. Change their role first.");
      await ctx.tx.delete(roles).where(eq(roles.id, row.id));
      ctx.note({ target: row.slug });
      return done;
    },
  });
}

/** Removes everything a person had here: groups, grants, tokens and personal values. */
export async function forget(ctx: Pick<Context, "tx">, userId: string) {
  const { tx } = ctx;
  await tx.execute(sql`delete from group_members where principal_kind = 'user' and principal_id = ${userId}`);
  await tx.execute(sql`delete from grants where principal_kind = 'user' and principal_id = ${userId}`);
  await tx.execute(
    sql`update tokens set revoked_at = now() where principal_kind = 'user' and principal_id = ${userId} and revoked_at is null`,
  );
  await tx.execute(
    sql`update requests set status = 'canceled', closed_at = now() where requester_kind = 'user' and requester_id = ${userId} and status = 'open'`,
  );
  await tx.execute(sql`delete from secrets where owner_id = ${userId}`);
  await tx.delete(members).where(eq(members.userId, userId));
}

function knownActions(rules: { actions: string[] }[]) {
  for (const { actions } of rules) {
    for (const action of actions) {
      if (
        action !== "*" &&
        !allActions.some((a) => a === action || (action.endsWith(".*") && a.startsWith(action.slice(0, -1))))
      ) {
        throw new Refusal("invalid_request", `There is no action called ${action}.`);
      }
    }
  }
}
const showInvitation = (row: typeof invitations.$inferSelect) => ({
  id: row.id,
  email: row.email,
  role: row.role,
  expiresAt: row.expiresAt.toISOString(),
  createdAt: row.createdAt.toISOString(),
});
