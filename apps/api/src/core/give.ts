import { grants, groupMembers, groups, roles, type Transaction } from "@hirz/db";
import {
  beyond,
  organizationActions,
  organizationRoles,
  projectActions,
  projectRoles,
  type Rule,
  withAttributes,
} from "@hirz/permissions";
import { and, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import type { Actor, Context } from "./context";
import { notFound, Refusal } from "./errors";

const inProjects = Object.keys(projectActions);
const everywhere = [...Object.keys(organizationActions), ...inProjects];

/** Nobody gives, changes or takes a right that they do not hold themselves. A token holds only what its limits leave. */
export function mayGive(
  holder: { rules: Rule[]; actor: Pick<Actor, "limits"> },
  given: Rule[],
  scope: "organization" | "project",
) {
  const all = scope === "organization" ? everywhere : inProjects;
  const missing = new Set(beyond(holder.rules, given, all));
  if (holder.actor.limits) for (const action of beyond(holder.actor.limits, given, all)) missing.add(action);
  if (missing.size)
    throw new Refusal("not_allowed", "You cannot give rights that you do not have.", { missing: [...missing] });
}

async function roleNamed(tx: Transaction, scope: "organization" | "project", slug: string) {
  const builtIn = (scope === "organization" ? organizationRoles : projectRoles).find((role) => role.slug === slug);
  if (builtIn) return builtIn;
  const [own] = await tx
    .select()
    .from(roles)
    .where(and(eq(roles.scope, scope), eq(roles.slug, slug)));
  if (!own) throw notFound(`The role ${slug}`);
  return own;
}
export const organizationRole = (tx: Transaction, slug: string) => roleNamed(tx, "organization", slug);
export const projectRole = (tx: Transaction, slug: string) => roleNamed(tx, "project", slug);

export type Standing = { role: string | null; attributes?: Record<string, string> };

/**
 * Whoever can act as somebody else, or puts somebody into a group, hands over
 * everything that comes with it: the role in the organisation and the access
 * in every project. All of it has to be theirs already.
 */
export async function mayHandOver(
  ctx: Pick<Context, "tx" | "rules" | "actor" | "rulesIn">,
  principal: { kind: "user" | "machine" | "group"; id: string } & Standing,
) {
  const { tx } = ctx;
  const theirs =
    principal.kind === "group"
      ? []
      : await tx
          .select({ id: groups.id, role: groups.role })
          .from(groupMembers)
          .innerJoin(groups, eq(groups.id, groupMembers.groupId))
          .where(and(eq(groupMembers.principalKind, principal.kind), eq(groupMembers.principalId, principal.id)));
  // An attribute that a pattern names counts with the value it has, and not at all when it is missing.
  const filled = (rules: Rule[]) =>
    principal.kind === "group" ? rules : withAttributes(rules, { ...principal.attributes, id: principal.id });
  for (const slug of [principal.role, ...theirs.map((group) => group.role)])
    if (slug) mayGive(ctx, filled((await organizationRole(tx, slug)).rules), "organization");
  const held = await tx
    .select()
    .from(grants)
    .where(
      and(
        or(
          and(eq(grants.principalKind, principal.kind), eq(grants.principalId, principal.id)),
          theirs.length
            ? and(
                eq(grants.principalKind, "group"),
                inArray(
                  grants.principalId,
                  theirs.map((group) => group.id),
                ),
              )
            : undefined,
        ),
        or(isNull(grants.expiresAt), gt(grants.expiresAt, sql`now()`)),
      ),
    );
  for (const grant of held) {
    const given = grant.role ? (await projectRole(tx, grant.role)).rules : (grant.rules ?? []);
    mayGive({ rules: await ctx.rulesIn(grant.projectId), actor: ctx.actor }, filled(given), "project");
  }
}
