import { type Context, keyVersionOf, newKey, open, type RootKey, seal } from "@hirz/crypto";
import { given, hot, organizationKeys, projectKeys, type Queries } from "@hirz/db";
import { and, desc, eq, ne } from "drizzle-orm";
import type { ProjectContext } from "./context";

type Held = { key: Buffer; until: number };
const FRESH = 5 * 60_000;
const STALE = 60 * 60_000;

/**
 * Hands out the keys that seal values: root, then organisation, then project.
 * An opened organisation key stays in memory for five minutes. While the key
 * service is down it is used for up to an hour, so reads go on.
 */
export class Keys {
  readonly #held = new Map<string, Held>();
  readonly #newest = new Map<string, { version: number; until: number }>();
  constructor(
    private readonly root: RootKey,
    private readonly previous?: RootKey,
  ) {}

  async startOrganization(db: Queries, orgId: string) {
    await this.#addOrganizationKey(db, orgId, 1);
  }

  async #addOrganizationKey(db: Queries, orgId: string, version: number) {
    const key = newKey();
    const wrapped = await this.root.wrap(key, { org: orgId, version });
    await db.insert(organizationKeys).values({ orgId, version, rootKeyId: this.root.id, wrapped });
    this.#keep(`org/${orgId}/${version}`, key);
    return key;
  }

  async addProjectKey(db: Queries, orgId: string, projectId: string): Promise<number> {
    const [last] = await db
      .select({ version: projectKeys.version })
      .from(projectKeys)
      .where(eq(projectKeys.projectId, projectId))
      .orderBy(desc(projectKeys.version))
      .limit(1)
      .for("update");
    const version = (last?.version ?? 0) + 1;
    const own = await this.#organization(db, orgId);
    const wrapped = seal(own.key, own.version, newKey(), {
      org: orgId,
      project: projectId,
      version,
    });
    await db.insert(projectKeys).values({ orgId, projectId, version, orgKeyVersion: own.version, wrapped });
    return version;
  }

  /** Something that belongs to the organisation and to no project. */
  async sealFor(db: Queries, orgId: string, value: string | Buffer, context: Context): Promise<Buffer> {
    const own = await this.#organization(db, orgId);
    return seal(own.key, own.version, value, { ...context, org: orgId });
  }
  async openFor(db: Queries, orgId: string, sealed: Buffer, context: Context): Promise<Buffer> {
    const own = await this.#organization(db, orgId, keyVersionOf(sealed));
    return open(own.key, sealed, { ...context, org: orgId });
  }

  /** The keys of one project for one request. They are looked up once, however many values it opens. */
  of(db: Queries, orgId: string, projectId: string): ProjectContext["keys"] {
    let found: Promise<ProjectKeys> | undefined;
    const held = new Map<number, ProjectKeys>();
    return async (sealed?: Buffer) => {
      if (!sealed || found) return (found ??= this.project(db, orgId, projectId));
      const version = keyVersionOf(sealed);
      let keys = held.get(version);
      if (keys) return keys;
      const remembered = this.#held.get(`project/${projectId}/${version}`);
      if (!remembered || remembered.until < Date.now()) return (found = this.project(db, orgId, projectId));
      held.set(version, (keys = new ProjectKeys(orgId, projectId, version, new Map([[version, remembered.key]]))));
      return keys;
    };
  }

  async project(db: Queries, orgId: string, projectId: string): Promise<ProjectKeys> {
    const rows = await hot(
      db,
      "project keys",
      (it) =>
        it
          .select()
          .from(projectKeys)
          .where(eq(projectKeys.projectId, given("id")))
          .orderBy(desc(projectKeys.version)),
      { id: projectId },
    );
    const opened = new Map<number, Buffer>();
    for (const row of rows) {
      const name = `project/${projectId}/${row.version}`;
      const held = this.#held.get(name);
      if (held && held.until > Date.now()) {
        opened.set(row.version, held.key);
        continue;
      }
      const own = await this.#organization(db, orgId, row.orgKeyVersion);
      const key = open(own.key, row.wrapped, {
        org: orgId,
        project: projectId,
        version: row.version,
      });
      this.#keep(name, key);
      opened.set(row.version, key);
    }
    const newest = rows[0]?.version;
    if (!newest) throw new Error("The project has no key.");
    return new ProjectKeys(orgId, projectId, newest, opened);
  }

  async #organization(db: Queries, orgId: string, version?: number) {
    const remembered = this.#newest.get(orgId);
    if (version === undefined && remembered && remembered.until > Date.now()) version = remembered.version;
    if (version !== undefined) {
      const held = this.#held.get(`org/${orgId}/${version}`);
      if (held && held.until > Date.now()) return { key: held.key, version };
    }
    const [row] = await db
      .select()
      .from(organizationKeys)
      .where(
        and(
          eq(organizationKeys.orgId, orgId),
          version === undefined ? undefined : eq(organizationKeys.version, version),
        ),
      )
      .orderBy(desc(organizationKeys.version))
      .limit(1);
    if (!row) throw new Error("The organisation has no key.");
    this.#newest.set(orgId, { version: row.version, until: Date.now() + FRESH });
    const name = `org/${orgId}/${row.version}`;
    const root = row.rootKeyId === this.root.id ? this.root : this.previous;
    if (!root) throw new Error(`The stored keys belong to another root key (${row.rootKeyId}).`);
    try {
      const key = await root.unwrap(row.wrapped, { org: orgId, version: row.version });
      this.#keep(name, key);
      return { key, version: row.version };
    } catch (error) {
      const held = this.#held.get(name);
      if (held && held.until + STALE > Date.now()) return { key: held.key, version: row.version };
      throw error;
    }
  }

  #keep(name: string, key: Buffer) {
    if (this.#held.size > 10_000) this.#held.clear();
    this.#held.set(name, { key, until: Date.now() + FRESH });
  }

  /**
   * Moves every stored key to the current root key. Each row is its own
   * transaction, so a crash loses nothing and the next run goes on.
   */
  async moveToCurrentRoot(system: Queries, batch = 100): Promise<number> {
    let moved = 0;
    while (true) {
      const rows = await system
        .select()
        .from(organizationKeys)
        .where(ne(organizationKeys.rootKeyId, this.root.id))
        .limit(batch);
      if (!rows.length) return moved;
      for (const row of rows) {
        if (!this.previous || row.rootKeyId !== this.previous.id) {
          throw new Error(`A stored key belongs to the root key ${row.rootKeyId}, which is not configured.`);
        }
        const context = { org: row.orgId, version: row.version };
        const wrapped = await this.root.wrap(await this.previous.unwrap(row.wrapped, context), context);
        await system
          .update(organizationKeys)
          .set({ wrapped, rootKeyId: this.root.id })
          .where(
            and(
              eq(organizationKeys.orgId, row.orgId),
              eq(organizationKeys.version, row.version),
              eq(organizationKeys.rootKeyId, row.rootKeyId),
            ),
          );
        moved++;
      }
    }
  }
}

export class ProjectKeys {
  constructor(
    private readonly orgId: string,
    private readonly projectId: string,
    readonly newest: number,
    private readonly keys: Map<number, Buffer>,
  ) {}
  seal(value: string | Buffer, context: Context): Buffer {
    return seal(this.keys.get(this.newest)!, this.newest, value, {
      ...context,
      org: this.orgId,
      project: this.projectId,
    });
  }
  open(sealed: Buffer, context: Context): Buffer {
    const key = this.keys.get(keyVersionOf(sealed));
    if (!key) throw new Error("The key of this value is not there.");
    return open(key, sealed, { ...context, org: this.orgId, project: this.projectId });
  }
  /** Always the first key, so equal values stay equal after a key rotation. */
  get fingerprintKey(): Buffer {
    return this.keys.get(1)!;
  }
}
