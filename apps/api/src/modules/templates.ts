import { type AnswerInput, contract } from "@hirz/contracts";
import { environments, grants, groups, policies, projectTemplates, roles, type TemplateContent } from "@hirz/db";
import { projectRoles } from "@hirz/permissions";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Context, Project } from "../core/context";
import { done, notFound } from "../core/errors";
import { mayGive } from "../core/give";
import type { Api } from "../core/server";

/** Fills a new project. A role that is missing is made; one that exists stays as it is. */
export async function applyTemplate(ctx: Context, project: Project, content: TemplateContent) {
  const base = { orgId: ctx.org.id, projectId: project.id };
  if (content.roles?.length)
    await ctx.tx
      .insert(roles)
      .values(content.roles.map((role) => ({ orgId: ctx.org.id, scope: "project" as const, ...role })))
      .onConflictDoNothing();
  const slugs = content.groups.map((g) => g.slug);
  const known = slugs.length
    ? await ctx.tx.select({ id: groups.id, slug: groups.slug }).from(groups).where(inArray(groups.slug, slugs))
    : [];
  for (const { slug, role } of content.groups) {
    const group = known.find((g) => g.slug === slug);
    if (group)
      await ctx.tx.insert(grants).values({
        ...base,
        principalKind: "group",
        principalId: group.id,
        role,
        createdBy: ctx.actor.name,
      });
  }
  for (const policy of content.policies) await ctx.tx.insert(policies).values({ ...base, ...policy });
}

/** The parts of a project that a template can carry, always in the same order, so two projects can be compared. */
export async function contentOf(ctx: Context, projectId: string): Promise<TemplateContent> {
  const list = await ctx.tx
    .select({ name: environments.name, slug: environments.slug })
    .from(environments)
    .where(eq(environments.projectId, projectId))
    .orderBy(asc(environments.position));
  const held = await ctx.tx
    .select({ slug: groups.slug, role: grants.role })
    .from(grants)
    .innerJoin(groups, and(eq(grants.principalKind, "group"), sql`${groups.id}::text = ${grants.principalId}`))
    .where(and(eq(grants.projectId, projectId), isNull(grants.expiresAt), sql`${grants.role} is not null`))
    .orderBy(groups.slug, grants.role);
  const own = held.map((g) => g.role!).filter((slug) => !projectRoles.some((role) => role.slug === slug));
  const kept = own.length
    ? await ctx.tx
        .select({ slug: roles.slug, name: roles.name, description: roles.description, rules: roles.rules })
        .from(roles)
        .where(and(eq(roles.scope, "project"), inArray(roles.slug, own)))
        .orderBy(roles.slug)
    : [];
  const guards = await ctx.tx.select().from(policies).where(eq(policies.projectId, projectId)).orderBy(policies.name);
  return {
    environments: list,
    groups: held.map((g) => ({ slug: g.slug, role: g.role! })),
    roles: kept,
    policies: guards.map(({ kind, name, environments, path, steps, breakGlass, maxHours }) => ({
      kind,
      name,
      environments,
      path,
      steps,
      breakGlass,
      maxHours,
    })),
  };
}

type Shown = AnswerInput<typeof contract.templates.create>;
const show = (row: typeof projectTemplates.$inferSelect): Shown => ({
  id: row.id,
  name: row.name,
  description: row.description,
  content: row.content as Shown["content"],
  createdAt: row.createdAt.toISOString(),
});

export function templatesModule(api: Api) {
  /** Whoever uses the template makes its roles, so its author needs the right to. */
  const check = (ctx: Context, content: { roles?: { rules: unknown[] }[] }) => {
    if (!content.roles?.length) return;
    ctx.need("roles.manage");
    for (const { rules } of content.roles) mayGive(ctx, rules as never, "organization");
  };
  const templateOf = async (ctx: Context, id: string) => {
    const [row] = await ctx.tx.select().from(projectTemplates).where(sql`${projectTemplates.id}::text = ${id}`);
    if (!row) throw notFound("The template");
    return row;
  };
  api.group("templates", contract.templates, {
    list: async (ctx) => ({
      items: (await ctx.tx.select().from(projectTemplates).orderBy(projectTemplates.name)).map(show),
    }),
    create: async (ctx, { body }) => {
      let content = body.content as TemplateContent | undefined;
      if (body.project) {
        const project = await ctx.openProject(body.project);
        project.need("access.read");
        content = await contentOf(ctx, project.row.id);
      } else check(ctx, content!);
      const [row] = await ctx.tx
        .insert(projectTemplates)
        .values({ orgId: ctx.org.id, name: body.name, description: body.description, content: content! })
        .returning();
      ctx.note({ target: body.name });
      return show(row!);
    },
    update: async (ctx, { params, body }) => {
      const row = await templateOf(ctx, params.template);
      if (body.content) check(ctx, body.content);
      const [next] = await ctx.tx
        .update(projectTemplates)
        .set(body as never)
        .where(eq(projectTemplates.id, row.id))
        .returning();
      ctx.note({ target: row.name, changed: Object.keys(body) });
      return show(next!);
    },
    delete: async (ctx, { params }) => {
      const row = await templateOf(ctx, params.template);
      await ctx.tx.delete(projectTemplates).where(eq(projectTemplates.id, row.id));
      ctx.note({ target: row.name });
      return done;
    },
  });
}
