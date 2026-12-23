import { type AnswerInput, contract } from "@hirz/contracts";
import {
  environments,
  folders,
  grants,
  groups,
  machines,
  outer,
  projects,
  projectTemplates,
  rotations,
  secrets,
  type Transaction,
} from "@hirz/db";
import { projectActions, type Rule } from "@hirz/permissions";
import { and, asc, eq, gt, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { isUuid, refuse } from "../core/access";
import type { Context, Project } from "../core/context";
import { cutOffLeases } from "../core/cut-off";
import { done, notFound, Refusal } from "../core/errors";
import { mayGive, projectRole } from "../core/give";
import type { Api } from "../core/server";
import { slugFor } from "../core/slug";
import { needRoom } from "./billing/size";
import { needOpenEnvironment, needOpenPath } from "./secrets/change";
import { needNoGainIn } from "./secrets/gain";
import { type Environment, environmentOf } from "./secrets/places";

type Shown = AnswerInput<typeof contract.projects.create>;
const showEnvironment = ({ id, name, slug, position }: Environment) => ({
  id,
  name,
  slug,
  position,
});
const showProject = (row: Project, list: Environment[]): Shown => ({
  ...row,
  createdAt: row.createdAt.toISOString(),
  deletedAt: row.deletedAt?.toISOString() ?? null,
  environments: list
    .filter((e) => e.projectId === row.id)
    .sort((a, b) => a.position - b.position)
    .map(showEnvironment),
});
const environmentsOf = (tx: Transaction, ids: string[]) =>
  ids.length ? tx.select().from(environments).where(inArray(environments.projectId, ids)) : Promise.resolve([]);

const usual = [
  { name: "Development", slug: "dev" },
  { name: "Staging", slug: "staging" },
  { name: "Production", slug: "prod" },
];

export async function addEnvironment(
  tx: Transaction,
  project: { orgId: string; id: string },
  name: string,
  slug: string,
  position: number,
) {
  const [row] = await tx
    .insert(environments)
    .values({ orgId: project.orgId, projectId: project.id, name, slug, position })
    .returning();
  await tx.insert(folders).values({ orgId: project.orgId, projectId: project.id, environmentId: row!.id, path: "/" });
  return row!;
}

/** The address of a new project: the wanted one when it is free, or one made from its name. */
export async function projectSlug(tx: Transaction, { name, slug }: { name: string; slug?: string | undefined }) {
  const taken = async (slug: string) =>
    !!(
      await tx
        .select({ id: projects.id })
        .from(projects)
        .where(and(eq(projects.slug, slug), isNull(projects.deletedAt)))
    )[0];
  if (!slug) return slugFor(name, taken);
  if (await taken(slug)) throw new Refusal("already_exists", "A project with this address already exists.", { slug });
  return slug;
}

export async function createProject(
  ctx: Context,
  body: {
    name: string;
    slug?: string | undefined;
    description: string;
    template?: string | undefined;
    /** Instead of the usual three. */
    environments?: { name: string; slug: string }[] | undefined;
  },
) {
  const { tx, org, actor } = ctx;
  const [template] = body.template
    ? await tx.select().from(projectTemplates).where(eq(projectTemplates.id, body.template))
    : [];
  if (body.template && !template) throw notFound("The template");
  await needRoom(ctx.services, tx, org, "projects");
  const slug = await projectSlug(tx, body);
  const [row] = await tx
    .insert(projects)
    .values({
      orgId: org.id,
      name: body.name,
      slug,
      description: body.description,
      templateId: template?.id ?? null,
    })
    .returning();
  await ctx.services.keys.addProjectKey(tx, org.id, row!.id);
  const list: Environment[] = [];
  for (const [i, e] of (template?.content.environments ?? body.environments ?? usual).entries())
    list.push(await addEnvironment(tx, row!, e.name, e.slug, i));
  await tx.insert(grants).values({
    orgId: org.id,
    projectId: row!.id,
    principalKind: actor.principal.kind,
    principalId: actor.principal.id,
    role: "admin",
    createdBy: actor.name,
  });
  if (template) {
    const { applyTemplate } = await import("./templates");
    await applyTemplate(ctx, row!, template.content);
  }
  return showProject(row!, list);
}

const foldersOf = (ctx: Context, { id }: Environment) =>
  ctx.tx
    .select({ id: folders.id, path: folders.path })
    .from(folders)
    .where(and(eq(folders.environmentId, id), isNull(folders.deletedAt)));

export function projectsModule(api: Api) {
  api.group("projects", contract.projects, {
    list: async (ctx, { query }) => {
      const rows = await ctx.tx
        .select()
        .from(projects)
        .where(
          query.deleted
            ? and(isNotNull(projects.deletedAt), gt(projects.deletedAt, sql`now() - interval '30 days'`))
            : isNull(projects.deletedAt),
        )
        .orderBy(asc(projects.name));
      const seen: Project[] = [];
      for (const row of rows) {
        const project = await ctx.openProject(row.id, { deleted: query.deleted }).catch((error) => {
          if (error instanceof Refusal) return null;
          throw error;
        });
        if (project && (!query.deleted || project.can("project.delete"))) seen.push(row);
      }
      const list = await environmentsOf(
        ctx.tx,
        seen.map((r) => r.id),
      );
      return { items: seen.map((row) => showProject(row, list)) };
    },
    create: async (ctx, { body }) => {
      const project = await createProject(ctx, body);
      ctx.note({ target: project.name, projectId: project.id });
      return project;
    },
    get: async (ctx) => ({
      ...showProject(ctx.project.row, await environmentsOf(ctx.tx, [ctx.project.row.id])),
      actions: Object.keys(projectActions).filter((a) => ctx.project.can(a as "project.read")),
    }),
    update: async (ctx, { body }) => {
      const { row } = ctx.project;
      const [next] = await ctx.tx.update(projects).set(body).where(eq(projects.id, row.id)).returning();
      ctx.note({ target: row.name, ...body });
      return showProject(next!, await environmentsOf(ctx.tx, [row.id]));
    },
    delete: async (ctx) => {
      const { row } = ctx.project;
      if (row.deletionProtected)
        throw new Refusal("protected", "This project is protected. Turn the protection off first.");
      await ctx.tx.update(projects).set({ deletedAt: new Date() }).where(eq(projects.id, row.id));
      await cutOffLeases(ctx.services, ctx.tx);
      ctx.note({ target: row.name });
      return done;
    },
    restore: async (ctx) => {
      const { row } = ctx.project;
      if (!row.deletedAt) throw new Refusal("invalid_request", "This project is not deleted.");
      await needRoom(ctx.services, ctx.tx, ctx.org, "projects");
      const [next] = await ctx.tx.update(projects).set({ deletedAt: null }).where(eq(projects.id, row.id)).returning();
      ctx.note({ target: row.name });
      return showProject(next!, await environmentsOf(ctx.tx, [row.id]));
    },
    rotateKey: async (ctx) => ({
      version: await ctx.services.keys.addProjectKey(ctx.tx, ctx.org.id, ctx.project.row.id),
    }),
    createEnvironment: async (ctx, { body }) => {
      const list = await environmentsOf(ctx.tx, [ctx.project.row.id]);
      const slug = body.slug ?? (await slugFor(body.name, async (s) => list.some((e) => e.slug === s)));
      const row = await addEnvironment(
        ctx.tx,
        ctx.project.row,
        body.name,
        slug,
        Math.max(-1, ...list.map((e) => e.position)) + 1,
      );
      ctx.note({ target: slug });
      return showEnvironment(row);
    },
    updateEnvironment: async (ctx, { params, body }) => {
      const row = await environmentOf(ctx, params.environment);
      // A new slug would step out of the policies that name the old one.
      if (body.slug && body.slug !== row.slug) {
        await needOpenEnvironment(ctx, row);
        const slug = body.slug;
        await needNoGainIn(ctx, row, await foldersOf(ctx, row), (path) => ({ environment: slug, path }));
      }
      const [next] = await ctx.tx.update(environments).set(body).where(eq(environments.id, row.id)).returning();
      ctx.note({ target: row.slug, ...body });
      return showEnvironment(next!);
    },
    deleteEnvironment: async (ctx, { params }) => {
      const row = await environmentOf(ctx, params.environment);
      const list = await foldersOf(ctx, row);
      await needOpenPath(
        ctx,
        row,
        list.map((f) => f.path),
      );
      const inside = await ctx.tx
        .select({ path: folders.path, name: secrets.name, tags: secrets.tags })
        .from(secrets)
        .innerJoin(folders, eq(folders.id, secrets.folderId))
        .where(and(eq(secrets.environmentId, row.id), isNull(secrets.deletedAt)));
      for (const place of [{ path: "/", name: "", tags: [] }, ...inside])
        if (!ctx.project.can("secrets.delete", { environment: row.slug, ...place }))
          refuse("secrets.delete", { environment: row.slug, path: place.path });
      const rotating = await ctx.tx
        .select({ name: rotations.name })
        .from(rotations)
        .where(and(eq(rotations.environmentId, row.id), eq(rotations.removing, false)));
      // Without it nobody would end the credentials that it made.
      if (rotating.length)
        throw new Refusal("in_use", "Stop the rotations that write into this environment first.", {
          rotations: rotating.map(({ name }) => name),
        });
      await ctx.tx.delete(environments).where(eq(environments.id, row.id));
      await cutOffLeases(ctx.services, ctx.tx);
      ctx.note({ target: row.slug });
      return done;
    },
    access: async (ctx) => ({ items: await listGrants(ctx) }),
    grant: async (ctx, { body }) => {
      const { row } = ctx.project;
      const given = body.role ? (await projectRole(ctx.tx, body.role)).rules : (body.rules as Rule[]);
      mayGive({ ...ctx, rules: ctx.project.rules }, given, "project");
      if (body.expiresAt && Date.parse(body.expiresAt) <= Date.now())
        throw new Refusal("invalid_request", "This time is already over.");
      await needPrincipal(ctx, body.principal);
      const [grant] = await ctx.tx
        .insert(grants)
        .values({
          orgId: ctx.org.id,
          projectId: row.id,
          principalKind: body.principal.kind,
          principalId: body.principal.id,
          role: body.role ?? null,
          rules: (body.rules as never) ?? null,
          reason: body.reason,
          createdBy: ctx.actor.name,
          expiresAt: body.expiresAt ? new Date(body.expiresAt) : null,
        })
        .returning({ id: grants.id });
      ctx.note({
        target: `${body.principal.kind} ${body.principal.id}`,
        role: body.role,
        rules: body.rules,
        expiresAt: body.expiresAt,
      });
      return (await listGrants(ctx, grant!.id))[0]!;
    },
    revoke: async (ctx, { params }) => {
      const [grant] = await listGrants(ctx, params.grant);
      if (!grant) throw notFound("The access");
      const held = grant.role ? (await projectRole(ctx.tx, grant.role)).rules : (grant.rules as Rule[]);
      mayGive({ ...ctx, rules: ctx.project.rules }, held, "project");
      await ctx.tx.delete(grants).where(eq(grants.id, grant.id));
      ctx.note({ target: grant.principal.name, role: grant.role });
      return done;
    },
  });
}

export async function needPrincipal(ctx: Context, principal: { kind: string; id: string }) {
  const { tx } = ctx;
  const known =
    principal.kind === "user"
      ? (await tx.execute(sql`select 1 from members where user_id = ${principal.id}`)).rows.length
      : isUuid(principal.id) &&
        (
          await (principal.kind === "group"
            ? tx.select({ id: groups.id }).from(groups).where(eq(groups.id, principal.id))
            : tx.select({ id: machines.id }).from(machines).where(eq(machines.id, principal.id)))
        ).length;
  if (!known)
    throw notFound(principal.kind === "user" ? "The member" : principal.kind === "group" ? "The group" : "The machine");
}

async function listGrants(ctx: Context, id?: string) {
  const rows = await ctx.tx
    .select({
      grant: grants,
      name: sql<string | null>`case ${grants.principalKind}
      when 'user' then (select name from auth."user" where id::text = ${outer(grants.principalId)})
      when 'group' then (select name from groups where id::text = ${outer(grants.principalId)})
      else (select name from machines where id::text = ${outer(grants.principalId)}) end`,
    })
    .from(grants)
    .where(
      and(
        eq(grants.projectId, ctx.project.row.id),
        id ? sql`${grants.id}::text = ${id}` : undefined,
        or(isNull(grants.expiresAt), gt(grants.expiresAt, sql`now()`)),
      ),
    )
    .orderBy(asc(grants.id));
  return rows.map(({ grant, name }) => ({
    id: grant.id,
    principal: { kind: grant.principalKind, id: grant.principalId, name: name ?? "—" },
    role: grant.role,
    rules: grant.rules,
    reason: grant.reason,
    startsAt: grant.startsAt.toISOString(),
    expiresAt: grant.expiresAt?.toISOString() ?? null,
  }));
}
