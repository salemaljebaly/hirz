import { grants, groups, policies, type TemplateContent } from "@hirz/db";
import { inArray } from "drizzle-orm";
import type { Context, Project } from "../core/context";

export async function applyTemplate(ctx: Context, project: Project, content: TemplateContent) {
  const base = { orgId: ctx.org.id, projectId: project.id };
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
