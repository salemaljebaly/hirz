import { hashToken } from "@hirz/crypto";
import {
  type Database,
  given,
  grants,
  groupMembers,
  groups,
  hot,
  hotText,
  machineMethods,
  machines,
  members,
  organizations,
  projects,
  type Queries,
  roles,
  type Transaction,
  tokens,
} from "@hirz/db";
import {
  type Action,
  can,
  organizationRoles,
  type Place,
  projectActions,
  projectRoles,
  type Role,
  type Rule,
  withAttributes,
} from "@hirz/permissions";
import { inNetworks } from "@hirz/tunnel/network";
import { and, eq, gt, inArray, isNull, lte, notInArray, or, sql } from "drizzle-orm";
import type { Actor, Context, ProjectContext } from "./context";
import { notFound, Refusal } from "./errors";

const isUuid = (text: string) => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(text);

export type Caller = { actor: Actor; orgId: string };

/** Every token above this one still counts, however long the chain is. */
export const parentsLive = or(
  isNull(tokens.parentId),
  sql`not exists (
    with recursive above as (
      select id, parent_id, revoked_at, expires_at from tokens t where t.id = ${tokens.parentId}
      union all
      select t.id, t.parent_id, t.revoked_at, t.expires_at from tokens t join above on t.id = above.parent_id
    ) select from above where revoked_at is not null or expires_at <= now())`,
);
/** A bearer token: personal, machine or agent. */
export async function byToken(system: Database, token: string, ip: string): Promise<Caller> {
  const refused = () => new Refusal("not_signed_in", "This token is not valid, or it has ended.");
  const live = and(
    eq(tokens.hash, given("hash")),
    isNull(tokens.revokedAt),
    or(isNull(tokens.expiresAt), gt(tokens.expiresAt, sql`now()`)),
    or(isNull(tokens.maxUses), sql`${tokens.uses} < ${tokens.maxUses}`),
    // One fetches new tokens and the other opens the proxy for agents. Neither opens anything here.
    notInArray(tokens.kind, ["refresh", "session"]),
    // What was made from another token ends with it.
    parentsLive,
  );
  const [found] = await hot(
    system,
    "token",
    (db) =>
      db
        .select({
          row: tokens,
          networks: machineMethods.networks,
          person: sql<Person | null>`${sql.raw(personAt("tokens.principal_id"))}`,
        })
        .from(tokens)
        .leftJoin(machineMethods, eq(machineMethods.id, tokens.methodId))
        .where(live),
    { hash: hashToken(token) },
  );
  if (!found) throw refused();
  const { row, networks, person } = found;
  // The networks of the way it was made with count as they are now, not as they were then.
  if ([row.networks, networks].some((list) => list?.length && !inNetworks(ip, list))) {
    throw new Refusal("network_not_allowed", "This token may not be used from this network.");
  }
  if (row.maxUses !== null) {
    // Counted in one statement, so two requests cannot share the last use.
    const counted = await system
      .update(tokens)
      .set({ uses: sql`${tokens.uses} + 1`, lastUsedAt: sql`now()` })
      .where(and(eq(tokens.id, row.id), sql`${tokens.uses} < ${tokens.maxUses}`));
    if (!counted.rowCount) throw refused();
  } else if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) {
    await system.update(tokens).set({ lastUsedAt: sql`now()` }).where(eq(tokens.id, row.id));
  }
  const principal = { kind: row.principalKind, id: row.principalId };
  const actor: Actor = {
    kind: row.kind === "agent" ? "agent" : principal.kind,
    principal,
    id: row.kind === "agent" ? row.id : principal.id,
    name: row.name,
    email: null,
    secondFactor: null,
    tokenId: row.id,
    limits: row.limits,
  };
  if (principal.kind === "user") {
    if (!person) throw refused();
    Object.assign(actor, {
      email: person.email,
      secondFactor: person.secondFactor,
      name: row.kind === "agent" || row.kind === "oauth" ? `${row.name} (${person.name})` : person.name,
    });
  }
  return { actor, orgId: row.orgId };
}

type Person = { id: string; name: string; email: string; secondFactor: boolean };
/** Nothing for somebody whom the people of this server blocked. */
const personAt = (id: string) => `(select json_build_object('id', u.id, 'name', u.name, 'email', u.email,
    'secondFactor', coalesce(u."twoFactorEnabled", false)) from auth."user" u where u.id::text = ${id}
    and not exists (select from server_people b where b.user_id = ${id} and b.blocked_at is not null))`;
export async function personById(system: Queries, id: string): Promise<Person | null> {
  const [row] = await hotText<{ person: Person | null }>(system, "person", `select ${personAt("$1")} as person`, [id]);
  return row!.person;
}

async function rolesNamed(tx: Transaction, scope: "organization" | "project", slugs: string[]): Promise<Role[]> {
  const builtIn = (scope === "organization" ? organizationRoles : projectRoles).filter((r) => slugs.includes(r.slug));
  const rest = slugs.filter((s) => !builtIn.some((r) => r.slug === s));
  if (!rest.length) return builtIn;
  return [
    ...builtIn,
    ...(await tx
      .select()
      .from(roles)
      .where(and(eq(roles.scope, scope), inArray(roles.slug, rest)))),
  ];
}

export type Standing = {
  org: typeof organizations.$inferSelect;
  rules: Rule[];
  attributes: Record<string, string>;
  groupIds: string[];
};

/** Membership is read on every request, so taking it away works at once. */
export function needOpen({ state, stateReason }: Pick<Standing["org"], "state" | "stateReason">) {
  if (state === "open") return;
  const why = state === "closed" ? "Its owner closed it." : (stateReason ?? "");
  throw new Refusal("organization_stopped", `Nobody gets into this organisation at the moment. ${why}`.trim(), {
    state,
  });
}
export function needNetwork({ settings: { allowedNetworks } }: Pick<Standing["org"], "settings">, ip: string) {
  if (allowedNetworks?.length && !inNetworks(ip, allowedNetworks))
    throw new Refusal("network_not_allowed", "This organisation does not allow your network.");
}
export async function standing(
  tx: Transaction,
  actor: Actor,
  options: { stopped?: boolean } = {},
): Promise<Standing | undefined> {
  const { kind, id } = actor.principal;
  if (kind === "machine" && !isUuid(id)) return;
  // One question for all of it, because every request asks it. There is a row for each of their groups.
  const found = await hot(
    tx,
    `standing of a ${kind}`,
    (db) => {
      const own = kind === "user" ? members : machines;
      const them =
        kind === "user"
          ? and(eq(members.userId, given("id")), isNull(members.suspendedAt))
          : and(eq(machines.id, given("id")), isNull(machines.disabledAt));
      return db
        .select({
          org: organizations,
          row: { role: own.role, attributes: own.attributes, name: kind === "user" ? sql<null>`null` : machines.name },
          group: { id: groups.id, role: groups.role },
        })
        .from(organizations)
        .innerJoin(own, them)
        .leftJoin(
          groupMembers,
          and(eq(groupMembers.principalKind, sql.raw(`'${kind}'`)), eq(groupMembers.principalId, given("id"))),
        )
        .leftJoin(groups, eq(groups.id, groupMembers.groupId));
    },
    { id },
  );
  if (!found[0]) return;
  const { org, row } = found[0];
  // Told to members only. To others it does not exist.
  if (!options.stopped) needOpen(org);
  if (row.name !== null && actor.kind === "machine") actor.name = row.name;
  const mine = found.flatMap(({ group }) => group ?? []);
  const slugs = [row.role, ...mine.flatMap((g) => g.role ?? [])];
  const held = await rolesNamed(tx, "organization", slugs);
  const attributes = { ...row.attributes, id, ...(actor.email && { email: actor.email }) };
  return {
    org,
    attributes,
    groupIds: mine.map((g) => g.id),
    rules: withAttributes(
      held.flatMap((r) => r.rules),
      attributes,
    ),
  };
}

const allowed = (rules: Rule[], limits: Rule[] | null, action: Action, place?: Place) =>
  can(rules, action, place) && (!limits || can(limits, action, place));

export function refuse(action: Action, place?: Place): never {
  throw new Refusal("not_allowed", "You are not allowed to do this here.", { action, ...place });
}

export async function projectContext(
  ctx: Pick<Context, "tx" | "actor" | "services" | "org">,
  own: Standing,
  idOrSlug: string,
  options: { deleted?: boolean } = {},
): Promise<ProjectContext> {
  const { tx, actor } = ctx;
  const by = isUuid(idOrSlug) ? "id" : "slug";
  const [row] = await hot(
    tx,
    `project by ${by}${options.deleted ? ", also deleted" : ""}`,
    (db) =>
      db
        .select()
        .from(projects)
        .where(and(eq(projects[by], given("name")), options.deleted ? undefined : isNull(projects.deletedAt)))
        .orderBy(sql`${projects.deletedAt} nulls first`)
        .limit(1),
    { name: idOrSlug },
  );
  if (!row) throw notFound("The project");
  const rules = await projectRules(tx, actor, own, row.id);
  const project: ProjectContext = {
    row,
    rules,
    can: (action, place) => allowed(rules, actor.limits, action, place),
    need: (action, place) => project.can(action, place) || refuse(action, place),
    keys: ctx.services.keys.of(tx, ctx.org.id, row.id),
  };
  // Somebody without access learns nothing, not even that the project exists.
  if (!project.can("project.read")) throw notFound("The project");
  return project;
}

export async function projectRules(tx: Transaction, actor: Actor, own: Standing, projectId: string): Promise<Rule[]> {
  if (can(own.rules, "projects.all")) return [{ effect: "allow", actions: Object.keys(projectActions) }];
  const held = await tx
    .select({ role: grants.role, rules: grants.rules })
    .from(grants)
    .where(
      and(
        eq(grants.projectId, projectId),
        or(
          and(eq(grants.principalKind, actor.principal.kind), eq(grants.principalId, actor.principal.id)),
          own.groupIds.length
            ? and(eq(grants.principalKind, "group"), inArray(grants.principalId, own.groupIds))
            : undefined,
        ),
        lte(grants.startsAt, sql`now()`),
        or(isNull(grants.expiresAt), gt(grants.expiresAt, sql`now()`)),
      ),
    );
  const named = await rolesNamed(
    tx,
    "project",
    held.flatMap((g) => g.role ?? []),
  );
  return withAttributes([...named.flatMap((r) => r.rules), ...held.flatMap((g) => g.rules ?? [])], own.attributes);
}
export { allowed, isUuid };
