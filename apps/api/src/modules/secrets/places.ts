import { decoys, dynamicSecrets, environments, folders, given, hot, rotations, type Transaction } from "@hirz/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { isUuid } from "../../core/access";
import type { Context } from "../../core/context";
import { notFound } from "../../core/errors";

export type Environment = typeof environments.$inferSelect;
export type Folder = typeof folders.$inferSelect;

export async function environmentOf(ctx: Context, name: string): Promise<Environment> {
  const by = isUuid(name) ? "id" : "slug";
  const [row] = await hot(
    ctx.tx,
    `environment by ${by}`,
    (db) =>
      db
        .select()
        .from(environments)
        .where(and(eq(environments.projectId, given("project")), eq(environments[by], given("name")))),
    { project: ctx.project.row.id, name },
  );
  if (!row) throw notFound(`The environment ${name}`);
  return row;
}

/** Which environments the project has, and how often something changed in each. */
export const stampsOf = (ctx: Context) =>
  hot(
    ctx.tx,
    "stamps",
    (db) =>
      db
        .select({ id: environments.id, slug: environments.slug, stamp: environments.stamp })
        .from(environments)
        .where(eq(environments.projectId, given("project")))
        .orderBy(environments.id),
    { project: ctx.project.row.id },
  );

export async function folderAt(tx: Transaction, environmentId: string, path: string): Promise<Folder | undefined> {
  const [row] = await tx
    .select()
    .from(folders)
    .where(and(eq(folders.environmentId, environmentId), eq(folders.path, path), isNull(folders.deletedAt)));
  return row;
}
export async function needFolder(tx: Transaction, environmentId: string, path: string): Promise<Folder> {
  const row = await folderAt(tx, environmentId, path);
  if (!row) throw notFound(`The folder ${path}`);
  return row;
}

/** Makes a folder and every folder above it that is not there yet. */
export async function makeFolder(
  tx: Transaction,
  environment: Pick<Environment, "id" | "orgId" | "projectId">,
  path: string,
): Promise<Folder> {
  const parts = path.split("/").filter(Boolean);
  const paths = ["/", ...parts.map((_, i) => `/${parts.slice(0, i + 1).join("/")}`)];
  await tx
    .insert(folders)
    .values(
      paths.map((p) => ({
        orgId: environment.orgId,
        projectId: environment.projectId,
        environmentId: environment.id,
        path: p,
      })),
    )
    .onConflictDoNothing({
      target: [folders.environmentId, folders.path],
      where: sql`deleted_at is null`,
    });
  return needFolder(tx, environment.id, path);
}

export const isInside = (path: string, parent: string) =>
  parent === "/" || path === parent || path.startsWith(`${parent}/`);
export const inFolderTree = (column: any, parent: string) =>
  parent === "/" ? undefined : sql`(${column} = ${parent} or starts_with(${column}, ${`${parent}/`}))`;

/** What makes credentials and lives in a folder without being a secret. */
const makers = [dynamicSecrets, rotations, decoys] as const;
export async function makersIn(tx: Transaction, environmentId: string, path: string): Promise<string[]> {
  const names: string[] = [];
  for (const table of makers) {
    const there = and(eq(table.environmentId, environmentId), inFolderTree(table.path, path));
    names.push(...(await tx.select({ name: table.name }).from(table).where(there)).map(({ name }) => name));
  }
  return names;
}
export async function moveMakers(tx: Transaction, environmentId: string, from: string, to: string) {
  for (const table of makers)
    await tx
      .update(table)
      .set({ path: sql`${to}::text || substr(${table.path}, ${from.length + 1})` })
      .where(and(eq(table.environmentId, environmentId), inFolderTree(table.path, from)));
}
