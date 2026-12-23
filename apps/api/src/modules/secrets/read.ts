import { environments, folders, given, hot, imports, type Queries, secrets, secretVersions } from "@hirz/db";
import type { Action, Place } from "@hirz/permissions";
import { and, asc, eq, getTableColumns, isNull, or, sql } from "drizzle-orm";
import type { Context } from "../../core/context";
import { notFound, Refusal } from "../../core/errors";
import { type Environment, inFolderTree } from "./places";
import { type Content, openContent, type SecretRow } from "./store";

/** What nobody asks of a secret that was found. A folder has hundreds, and each column costs. */
const { orgId: _, projectId: __, createdAt: ___, deletedAt: ____, ...columns } = getTableColumns(secrets);
export type Found = Pick<SecretRow, keyof typeof columns> & {
  path: string;
  environment: string;
  sealed: Buffer;
  print: Buffer;
  from: string | null;
};

/** Nobody else's personal values, and none at all while somebody looks as another member. */
export function mine(ctx: Context) {
  const { principal, assumedBy, kind } = ctx.actor;
  return principal.kind === "user" && kind === "user" && !assumedBy ? principal.id : null;
}

export async function secretsIn(
  ctx: Context,
  environment: Environment,
  path: string,
  options: { recursive?: boolean; personal?: boolean; name?: string } = {},
): Promise<Found[]> {
  const me = options.personal ? mine(ctx) : null;
  const { recursive, name } = options;
  const query = (db: Queries) =>
    db
      .select({
        secret: columns,
        path: folders.path,
        sealed: secretVersions.sealed,
        print: secretVersions.fingerprint,
      })
      .from(secrets)
      .innerJoin(folders, eq(folders.id, secrets.folderId))
      .innerJoin(
        secretVersions,
        and(eq(secretVersions.secretId, secrets.id), eq(secretVersions.version, secrets.version)),
      )
      .where(
        and(
          eq(secrets.environmentId, given("environment")),
          isNull(secrets.deletedAt),
          recursive ? inFolderTree(folders.path, path) : eq(folders.path, given("path")),
          name === undefined ? undefined : eq(secrets.name, given("name")),
          me ? or(isNull(secrets.ownerId), eq(secrets.ownerId, given("me"))) : isNull(secrets.ownerId),
        ),
      )
      .orderBy(asc(folders.path), asc(secrets.name));
  const what = `secrets${name === undefined ? "" : " by name"}${me ? ", also mine" : ""}`;
  const values = { environment: environment.id, path, name, me };
  const rows = await (recursive ? query(ctx.tx).prepare("").execute(values) : hot(ctx.tx, what, query, values));
  const found = rows.map(({ secret, ...rest }) => ({
    ...secret,
    ...rest,
    environment: environment.slug,
    from: null,
  }));
  if (!me) return found;
  // A personal value stands in front of the shared one.
  const chosen = new Map<string, Found>();
  for (const row of found) {
    const key = `${row.path}\n${row.name}`;
    if (!chosen.has(key) || row.ownerId) chosen.set(key, row);
  }
  return [...chosen.values()];
}

export const folderName = ({ environment, path }: Place) => `${environment}${path}`;
/** The same request, where `look` hears about every folder that a value comes from, and may refuse. */
export function watched(ctx: Context, look: (from: string, place: Place, action: Action) => void): Context {
  const { project } = ctx;
  const can = (action: Action, place: Place = {}) => {
    look(folderName(place), place, action);
    return true;
  };
  return { ...ctx, project: { ...project, can } };
}

/** How much text the references of one request may bring together. */
const longest = 16_000_000;
/**
 * Reads values for one request: follows imports and references, and checks
 * the reader's rights at every place a value really comes from.
 */
export class Reader {
  #environments?: Map<string, Environment>;
  readonly #folders = new Map<string, Promise<Map<string, Found>>>();
  readonly #opened = new Map<string, Content>();
  /** Values that were put together. Each is made once, however many others refer to it. */
  readonly #made = new Map<Content, string>();
  #letters = 0;
  constructor(
    private readonly ctx: Context,
    private readonly options: { personal: boolean; check: boolean } = {
      personal: false,
      check: true,
    },
  ) {}

  async #environment(slug: string) {
    this.#environments ??= new Map(
      (await this.ctx.tx.select().from(environments).where(eq(environments.projectId, this.ctx.project.row.id))).map(
        (e) => [e.slug, e],
      ),
    );
    return this.#environments.get(slug);
  }

  async content(row: Found): Promise<Content> {
    const key = `${row.id}/${row.version}`;
    let content = this.#opened.get(key);
    if (!content)
      this.#opened.set(
        key,
        (content = openContent(await this.ctx.project.keys(row.sealed), row, row.version, row.sealed)),
      );
    return content;
  }

  /**
   * A folder with its imports. A later import wins over an earlier one, and
   * the folder's own secrets win over all of them.
   */
  folder(environment: Environment, path: string, trail: string[] = []): Promise<Map<string, Found>> {
    const key = `${environment.slug}${path}`;
    let result = this.#folders.get(key);
    if (!result) this.#folders.set(key, (result = this.#load(environment, path, [...trail, key])));
    return result;
  }
  async #load(environment: Environment, path: string, trail: string[]) {
    const result = new Map<string, Found>();
    const list = await hot(
      this.ctx.tx,
      "imports",
      (db) =>
        db
          .select({ source: environments, path: imports.sourcePath })
          .from(imports)
          .innerJoin(folders, eq(folders.id, imports.folderId))
          .innerJoin(environments, eq(environments.id, imports.sourceEnvironmentId))
          .where(
            and(eq(folders.environmentId, given("id")), eq(folders.path, given("path")), isNull(folders.deletedAt)),
          )
          .orderBy(asc(imports.position)),
      { id: environment.id, path },
    );
    for (const item of list) {
      const from = `${item.source.slug}${item.path}`;
      if (trail.includes(from)) continue;
      for (const row of (await this.folder(item.source, item.path, trail)).values()) {
        const place = {
          environment: row.environment,
          path: row.path,
          name: row.name,
          tags: row.tags,
        };
        if (this.options.check && !this.ctx.project.can("secrets.list", place)) continue;
        result.set(row.name, { ...row, from: row.from ?? from });
      }
    }
    for (const row of await secretsIn(this.ctx, environment, path, this.options)) result.set(row.name, row);
    return result;
  }

  /** The value with every reference filled in. */
  async value(row: Found, trail: string[] = []): Promise<string> {
    const place = { environment: row.environment, path: row.path, name: row.name, tags: row.tags };
    const here = `${row.environment}${row.path === "/" ? "/" : `${row.path}/`}${row.name}`;
    if (trail.includes(here)) {
      const loop = [...trail.slice(trail.indexOf(here)), here];
      throw new Refusal("reference_loop", `These references go in a circle: ${loop.join(" → ")}`, {
        loop,
      });
    }
    if (this.options.check && !this.ctx.project.can("secrets.read", place)) {
      throw new Refusal(
        "not_allowed",
        `You may not read ${here}${trail.length ? `, which ${trail.at(-1)} refers to` : ""}.`,
        { action: "secrets.read", ...place },
      );
    }
    const content = await this.content(row);
    const { value } = content;
    if (!value.includes("${")) return value;
    const made = this.#made.get(content);
    if (made !== undefined) return made;
    let result = "";
    let end = 0;
    for (const match of value.matchAll(/(\$?)\$\{([^${}\s]+)\}/g)) {
      result += value.slice(end, match.index);
      end = match.index + match[0].length;
      // `$${NAME}` is the text `${NAME}`, not a reference.
      const part = match[1] ? match[0].slice(1) : await this.#reference(match[2]!, row, [...trail, here]);
      result += part;
      // Ten values that each take the next one ten times would be ten thousand million.
      this.#letters += part.length;
      if (this.#letters > longest)
        throw new Refusal("too_large", `The references of ${trail[0] ?? here} make a value that is too long.`);
    }
    result += value.slice(end);
    this.#made.set(content, result);
    return result;
  }

  async #reference(text: string, from: Found, trail: string[]): Promise<string> {
    const own = await this.#environment(from.environment);
    const near = own && (await this.folder(own, from.path)).get(text);
    if (near) return this.value(near, trail);
    const parts = text.split(".");
    const environment = parts.length > 1 ? await this.#environment(parts[0]!) : undefined;
    if (environment) {
      // A name may hold dots, so the longest folder that exists is tried first.
      for (let split = parts.length - 1; split >= 1; split--) {
        const folder = await this.folder(environment, `/${parts.slice(1, split).join("/")}`);
        const row = folder.get(parts.slice(split).join("."));
        if (row) return this.value(row, trail);
      }
    }
    throw new Refusal("not_found", `${trail.at(-1)} refers to ${text}, which does not exist.`, {
      reference: text,
    });
  }

  async named(environment: Environment, path: string, name: string): Promise<Found> {
    const row = (await this.folder(environment, path)).get(name);
    if (!row) throw notFound(name);
    return row;
  }
}

/** Remembered at most once an hour, so reading stays a read. */
export function seen(ctx: Context, rows: Found[]) {
  const ids = rows.filter((r) => !r.lastReadAt || Date.now() - r.lastReadAt.getTime() > 3_600_000).map((r) => r.id);
  if (!ids.length) return;
  const orgId = ctx.org.id;
  ctx.after(() => {
    void ctx.services.system
      .execute(
        sql`update secrets set last_read_at = now() where org_id = ${orgId} and id in (${sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `,
        )})`,
      )
      .catch(() => {});
  });
}
