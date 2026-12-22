import {
  type AnswerInput,
  type Body,
  contract,
  type MigrationKind,
  type MigrationSource,
  migrationKinds,
} from "@hirz/contracts";
import { fingerprint, sha256 } from "@hirz/crypto";
import { environments, folders, imports, projects, tags } from "@hirz/db";
import {
  compare,
  folderKey,
  type Here,
  type Item,
  nothing,
  readSource,
  type Steps,
  sourceChoices,
  spotKey,
  sumOf,
  type Tree,
} from "@hirz/migrate";
import type { Service } from "@hirz/providers";
import { and, asc, eq, isNull } from "drizzle-orm";
import { refuse } from "../core/access";
import type { Context, ProjectContext } from "../core/context";
import { notFound, Refusal } from "../core/errors";
import type { Api } from "../core/server";
import { connectionFor, patient, serviceOf, toRefusal } from "./connections";
import { addEnvironment, createProject, projectSlug } from "./projects";
import { change, policyFor } from "./secrets/change";
import { type Environment, makeFolder } from "./secrets/places";
import { secretsIn } from "./secrets/read";
import { chunks, openContent, type Wish } from "./secrets/store";
import { wakeSyncs } from "./syncs/engine";

type Wanted = Body<typeof contract.migrations.compare>;
type Report = AnswerInput<typeof contract.migrations.compare>;

export function migrationsModule(api: Api) {
  const { services } = api;

  async function open(ctx: Context, kind: MigrationKind, id: string | undefined): Promise<Service | undefined> {
    const needed = migrationKinds[kind].connection;
    if (!needed) return undefined;
    // What a connection can read is more than what one project shows.
    ctx.need("connections.manage");
    if (!id) throw new Refusal("invalid_request", `Choose a connection to ${migrationKinds[kind].title}.`);
    const row = await connectionFor(ctx, id);
    if (row.kind !== needed)
      throw new Refusal("invalid_request", `This connection does not lead to ${migrationKinds[kind].title}.`, {
        kind: row.kind,
        needed,
      });
    await patient(ctx.tx);
    return serviceOf(services, ctx.tx, row);
  }

  async function read(ctx: Context, { kind, connection, source, environments }: Wanted): Promise<Tree> {
    const what = migrationKinds[kind].source.parse(source) as MigrationSource<MigrationKind>;
    const service = await open(ctx, kind, connection);
    const tree = await readSource(kind, what, service, environments).catch(toRefusal);
    if (!tree.environments.length) throw new Refusal("invalid_request", "There is nothing here that can be moved.");
    return tree;
  }

  api.group("migrations", contract.migrations, {
    choices: async (ctx, { body }) => {
      const service = await open(ctx, body.kind, body.connection);
      if (!service) return { items: [] };
      return { items: await sourceChoices(body.kind, body.field, service).catch(toRefusal) };
    },
    compare: async (ctx, { body }) => {
      const job = await planned(ctx, body, await read(ctx, body));
      ctx.note({ target: job.report.project.name, from: body.kind, written: false });
      return job.report;
    },
    write: async (ctx, { body }) => {
      const job = await planned(ctx, body, await read(ctx, body));
      if (body.id && body.id !== job.report.id)
        throw new Refusal("conflict", "Something changed since you looked. Compare again.", { id: job.report.id });
      const report = await carryOut(ctx, body, job);
      ctx.note({
        target: report.project.name,
        projectId: ctx.project.row.id,
        from: body.kind,
        written: true,
        environments: report.environments.map(({ slug, create, update }) => ({ slug, create, update })),
      });
      return report;
    },
  });
}

type Job = { tree: Tree; steps: Steps; report: Report; project: ProjectContext | undefined };

async function planned(ctx: Context, body: Wanted, tree: Tree): Promise<Job> {
  const { to } = body;
  let project: ProjectContext | undefined;
  let about: Report["project"];
  if (to.project) {
    project = await ctx.openProject(to.project);
    Object.defineProperty(ctx, "project", { value: project, configurable: true });
    about = { name: project.row.name, slug: project.row.slug, isNew: false };
  } else {
    ctx.need("projects.create");
    const name = to.name ?? tree.project.name;
    // Doing it twice by accident would leave two of the same.
    const [same] = to.name || to.slug ? [] : await projectsCalled(ctx, name);
    if (same)
      throw new Refusal("already_exists", `There is a project called ${name}. Choose it, or give the new one a name.`, {
        project: same.slug,
      });
    about = { name, slug: await projectSlug(ctx.tx, { name, slug: to.slug }), isNew: true };
  }
  const here = project ? await whatIsHere(ctx, tree) : nothing();
  const steps = compare(tree, here, body.replace);
  if (project) mayWrite(project, steps);

  const known = project
    ? await ctx.tx.select({ name: tags.name }).from(tags).where(eq(tags.projectId, project.row.id))
    : [];
  const newTags = [...new Set(writes(steps).flatMap(({ item }) => item.tags ?? []))]
    .filter((name) => !known.some((tag) => tag.name === name))
    .sort();
  if (newTags.length) project?.need("rules.manage");

  const list: Report["environments"] = [];
  for (const { slug, name } of tree.environments) {
    const own = steps.secrets.filter(({ item }) => item.environment === slug);
    const count = (kind: string) => own.filter((step) => step.kind === kind).length;
    const isNew = !here.environments.has(slug);
    const [environment] = isNew ? [] : await environmentsOf(ctx, slug);
    const paths = [...new Set(own.filter(isWrite).map(({ item }) => item.path))];
    list.push({
      slug,
      name: environment?.name ?? name,
      isNew,
      there: own.length,
      create: count("create"),
      update: count("update"),
      keep: count("keep"),
      same: count("same"),
      needsApproval: !!environment && !!paths.length && !!(await policyFor(ctx, environment, paths)),
      check: null,
    });
  }
  const changes = steps.secrets.flatMap(({ kind, item: { environment, path, name } }) =>
    kind === "same" ? [] : [{ environment, path, name, kind }],
  );
  const id = sha256(
    JSON.stringify([
      about,
      body.replace,
      steps.environments,
      steps.folders,
      steps.imports,
      steps.secrets.map(({ kind, item }) => [kind, item]),
    ]),
  ).slice(0, 32);
  const report: Report = {
    id,
    project: about,
    environments: list,
    changes,
    folders: steps.folders.length,
    imports: steps.imports.length,
    tags: newTags,
    references: tree.references,
    renamed: tree.renamed,
    leftovers: tree.leftovers,
    written: false,
    requests: [],
  };
  return { tree, steps, report, project };
}

const projectsCalled = (ctx: Context, name: string) =>
  ctx.tx
    .select({ slug: projects.slug })
    .from(projects)
    .where(and(eq(projects.name, name), isNull(projects.deletedAt)));
const isWrite = ({ kind }: Steps["secrets"][number]) => kind === "create" || kind === "update";
const writes = (steps: Steps) => steps.secrets.filter(isWrite);
const environmentsOf = (ctx: Context, slug?: string) =>
  ctx.tx
    .select()
    .from(environments)
    .where(and(eq(environments.projectId, ctx.project.row.id), slug ? eq(environments.slug, slug) : undefined));

function mayWrite(project: ProjectContext, steps: Steps) {
  if (steps.environments.length) project.need("environments.manage");
  for (const { environment, path } of steps.folders) project.need("folders.manage", { environment, path });
  for (const { environment, path } of steps.imports) project.need("imports.manage", { environment, path });
  for (const { item } of writes(steps)) {
    const { environment, path, name } = item;
    const place = { environment, path, name, tags: item.tags ?? [] };
    if (!project.can("secrets.write", place)) refuse("secrets.write", place);
  }
}

/** What the project holds now, in the environments that this is about. */
async function whatIsHere(ctx: Context, tree: Tree): Promise<Here> {
  const here = nothing();
  const { project, tx } = ctx;
  const keys = await project.keys();
  for (const environment of await environmentsOf(ctx)) {
    here.environments.add(environment.slug);
    if (!tree.environments.some(({ slug }) => slug === environment.slug)) continue;
    const at = { environment: environment.slug };
    const places = await tx
      .select({ id: folders.id, path: folders.path })
      .from(folders)
      .where(and(eq(folders.environmentId, environment.id), isNull(folders.deletedAt)));
    for (const { path } of places) here.folders.add(folderKey({ ...at, path }));
    for (const row of await secretsIn(ctx, environment, "/", { recursive: true })) {
      const place = { ...at, path: row.path, name: row.name };
      // Whether a value is the same as another says what it is.
      project.need("secrets.read", { ...place, tags: row.tags });
      const { value, comment, metadata } = openContent(keys, row, row.version, row.sealed);
      const { tags, reminder } = row;
      const item = { ...place, value, comment, metadata, tags, reminder: reminder ?? undefined } as Item;
      here.secrets.set(spotKey(place), { ...item, fixed: !!row.managedBy });
    }
    const rows = await tx
      .select({ path: folders.path, from: environments.slug, source: imports.sourcePath })
      .from(imports)
      .innerJoin(folders, eq(folders.id, imports.folderId))
      .innerJoin(environments, eq(environments.id, imports.sourceEnvironmentId))
      .where(eq(imports.environmentId, environment.id))
      .orderBy(asc(imports.position));
    for (const { path, from, source } of rows) {
      const key = folderKey({ ...at, path });
      here.imports.set(key, [...(here.imports.get(key) ?? []), { environment: from, path: source }]);
    }
  }
  return here;
}

async function carryOut(ctx: Context, body: Wanted, { tree, steps, report, project }: Job): Promise<Report> {
  const { tx } = ctx;
  if (!project) {
    const { name, slug } = report.project;
    const { description, environments } = { ...tree.project, environments: tree.environments };
    await createProject(ctx, { name, slug, description, environments });
    Object.defineProperty(ctx, "project", { value: await ctx.openProject(slug), configurable: true });
  } else {
    const count = (await environmentsOf(ctx)).length;
    for (const [i, { name, slug }] of steps.environments.entries())
      await addEnvironment(tx, project.row, name, slug, count + i);
  }
  const own = { orgId: ctx.org.id, projectId: ctx.project.row.id };
  if (report.tags.length) await tx.insert(tags).values(report.tags.map((name) => ({ ...own, name })));
  const places = new Map((await environmentsOf(ctx)).map((row) => [row.slug, row]));
  const environmentAt = (slug: string): Environment => {
    const row = places.get(slug);
    if (!row) throw notFound(`The environment ${slug}`);
    return row;
  };

  const requests: string[] = [];
  const leftovers = [...report.leftovers];
  const message = `Moved from ${migrationKinds[body.kind].title}`;
  const closed = async (environment: Environment, path: string) => {
    if (!(await policyFor(ctx, environment, [path]))) return false;
    leftovers.push({ kind: "protected", name: folderKey({ environment: environment.slug, path }) });
    return true;
  };
  for (const { environment: slug, path } of steps.folders) await makeFolder(tx, environmentAt(slug), path);
  const waiting = new Set<string>();
  for (const { slug } of tree.environments) {
    const wishes = writes(steps)
      .filter(({ item }) => item.environment === slug)
      .map(({ kind, item }): Wish => {
        const { path, name, value, comment, metadata, tags, reminder } = item;
        return {
          kind: "write",
          ...{ path, name, value, comment, metadata, tags, ownerId: null },
          ...(kind === "create" && { expected: 0 }),
          ...(reminder && { reminder }),
        };
      });
    for (const some of chunks(wishes, 1000)) {
      const { requestId } = await change(ctx, environmentAt(slug), some, message);
      if (!requestId) continue;
      requests.push(requestId);
      waiting.add(slug);
    }
  }
  for (const { environment: slug, path, from } of steps.imports) {
    const environment = environmentAt(slug);
    if (await closed(environment, path)) continue;
    const folder = await makeFolder(tx, environment, path);
    await tx.delete(imports).where(eq(imports.folderId, folder.id));
    const rows = [];
    for (const [position, source] of from.entries()) {
      const at = environmentAt(source.environment);
      await makeFolder(tx, at, source.path);
      const ids = { environmentId: environment.id, folderId: folder.id, sourceEnvironmentId: at.id };
      rows.push({ ...own, ...ids, sourcePath: source.path, position });
    }
    await tx.insert(imports).values(rows);
    await wakeSyncs(ctx, environment);
  }

  // Read back from the database, not from what was sent to it.
  const { fingerprintKey } = await ctx.project.keys();
  const print = (value: string) => fingerprint(fingerprintKey, value).toString("hex");
  const here = await whatIsHere(ctx, tree);
  for (const environment of report.environments) {
    if (waiting.has(environment.slug)) continue;
    const items = steps.secrets
      .filter(({ kind, item }) => kind !== "keep" && item.environment === environment.slug)
      .map(({ item }) => item);
    const found = items.flatMap((item) => here.secrets.get(spotKey(item)) ?? []);
    const [there, now] = [sumOf(items, print), sumOf(found, print)];
    const matches = there.count === now.count && there.checksum === now.checksum;
    if (!matches)
      throw new Refusal("failed", `What was written to ${environment.slug} is not what was read. Nothing was kept.`);
    environment.check = { there, here: now, matches };
  }
  return { ...report, leftovers, written: true, requests };
}
