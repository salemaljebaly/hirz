import type { KeyKind } from "@hirz/contracts";
import { type Algorithm, type AlgorithmName, algorithms } from "@hirz/crypto";
import { type Database, inOrganization, kmsKeys, kmsVersions, type Transaction } from "@hirz/db";
import { and, eq, isNull, lte, or, sql } from "drizzle-orm";
import { asSystem } from "../../core/as-system";
import type { Context, Services } from "../../core/context";
import type { Log } from "../../core/log";

export type KeyRow = typeof kmsKeys.$inferSelect;
export type VersionRow = typeof kmsVersions.$inferSelect;
export const algorithmOf = (kind: string): Algorithm => algorithms[kind as AlgorithmName & KeyKind];
/** Where the material belongs. It opens nowhere else. */
export const materialPlace = (key: string, version: number) => ({ use: "kms", key, version });
export const after = (days: number) => sql`now() + make_interval(days => ${days})`;

export async function addVersion(
  ctx: Pick<Context, "tx" | "project">,
  row: Pick<KeyRow, "id" | "orgId" | "kind">,
  version: number,
  given?: Buffer,
) {
  const algorithm = algorithmOf(row.kind);
  const material = given ?? algorithm.make();
  const keys = await ctx.project.keys();
  await ctx.tx.insert(kmsVersions).values({
    ...{ keyId: row.id, orgId: row.orgId, version },
    origin: given ? "imported" : "made",
    sealed: keys.seal(material, materialPlace(row.id, version)),
    publicKey: algorithm.publicKey?.(material) ?? null,
  });
}
export const openMaterial = async (ctx: Pick<Context, "project">, row: KeyRow, { sealed, version }: VersionRow) =>
  (await ctx.project.keys(sealed)).open(sealed, materialPlace(row.id, version));

/**
 * Where a key stands in the words of KMIP. Any other key of ours is active or
 * not. Somebody who turns a key off here turns it off for the client as well.
 */
export type Stage = "preActive" | "active" | "deactivated" | "compromised" | "destroyed" | "destroyedCompromised";
export function stageOf({ kmip, state, removeAt }: KeyRow): Stage {
  const past = (date?: string) => date !== undefined && Date.parse(date) <= Date.now();
  if (removeAt) return kmip?.compromisedAt ? "destroyedCompromised" : "destroyed";
  if (kmip?.compromisedAt) return "compromised";
  if (state === "off" || past(kmip?.deactivatesAt)) return "deactivated";
  return !kmip || past(kmip.activatesAt) ? "active" : "preActive";
}

export async function rotate(ctx: Context, row: KeyRow, given?: Buffer): Promise<KeyRow> {
  const [next] = await ctx.tx
    .update(kmsKeys)
    .set({ version: sql`${kmsKeys.version} + 1`, ...(row.rotateDays && { nextRotationAt: after(row.rotateDays) }) })
    .where(eq(kmsKeys.id, row.id))
    .returning();
  await addVersion(ctx, row, next!.version, given);
  ctx.note({ target: row.name, version: next!.version });
  ctx.emit("key.rotated", { id: row.id, name: row.name, version: next!.version });
  return next!;
}

/**
 * How often each version was used. A cipher with a random nonce of 96 bits is
 * safe for 2^32 messages under one key. A new version is made at half of that,
 * so the seconds that are not written down yet do not matter.
 */
export const enough = 2 ** 31;
type Counted = { orgId: string; key: string; version: number; uses: number; at: string };
export class Uses {
  #counts = new Map<string, Counted>();
  readonly #timer: Timer;
  constructor(
    readonly app: Database,
    readonly log: Log,
    seconds = 5,
  ) {
    this.#timer = setInterval(() => void this.write(), seconds * 1000);
    this.#timer.unref();
  }
  add({ orgId, id }: KeyRow, version: number, uses = 1, at = new Date().toISOString()) {
    const name = `${id}/${version}`;
    const before = this.#counts.get(name);
    this.#counts.set(name, { orgId, key: id, version, uses: (before?.uses ?? 0) + uses, at });
  }
  async write() {
    const all = this.#counts;
    this.#counts = new Map();
    for (const [orgId, counts] of Map.groupBy(all.values(), (count) => count.orgId))
      try {
        await inOrganization(this.app, orgId, (tx) => written(tx, counts));
      } catch (error) {
        for (const { key, version, uses, at } of counts) this.add({ orgId, id: key } as KeyRow, version, uses, at);
        this.log.warn("The uses of keys could not be written down. They are kept and tried again", { error });
      }
  }
  async stop() {
    clearInterval(this.#timer);
    await this.write();
  }
}
/** In one order everywhere, so two servers never wait for each other. */
const written = (tx: Transaction, counts: Counted[]) =>
  tx.execute(sql`with counted as (
      select * from jsonb_to_recordset(${JSON.stringify(counts)}::jsonb) as c(key uuid, version int, uses bigint, at timestamptz)
    ), held as (
      select v.key_id, v.version from kms_versions v join counted c on c.key = v.key_id and c.version = v.version
      order by 1, 2 for update of v
    )
    update kms_versions v set uses = v.uses + c.uses, last_used_at = greatest(v.last_used_at, c.at)
    from counted c join held h on h.key_id = c.key and h.version = c.version
    where v.key_id = c.key and v.version = c.version`);

/** What time does to keys: new versions when they are due, and the end of those that were deleted. */
export async function dueKeys(services: Services) {
  const { system } = services;
  const who = { id: "keys", name: "Encryption keys" };
  const worn = sql`exists (select from kms_versions v where v.key_id = ${kmsKeys.id} and v.version = ${kmsKeys.version}
    and v.uses > ${enough}) and ${kmsKeys.kind} in ('aes-256-gcm', 'aes-128-gcm', 'chacha20-poly1305')`;
  // A client of KMIP makes its new keys itself: it keeps one name for each of them.
  const due = and(isNull(kmsKeys.removeAt), isNull(kmsKeys.kmip), or(lte(kmsKeys.nextRotationAt, sql`now()`), worn));
  const over = lte(kmsKeys.removeAt, sql`now()`);
  const place = { id: kmsKeys.id, orgId: kmsKeys.orgId, projectId: kmsKeys.projectId };
  const open = sql`exists (select from projects p where p.id = ${kmsKeys.projectId} and p.deleted_at is null)`;
  const all = await system
    .select(place)
    .from(kmsKeys)
    .where(and(or(due, over), open))
    .limit(500);
  for (const { id, ...where } of all) {
    // Somebody may have changed their mind since, or another worker was here.
    const still = async (ctx: Context, condition: typeof due) =>
      (
        await ctx.tx
          .select()
          .from(kmsKeys)
          .where(and(eq(kmsKeys.id, id), condition))
          .for("update", { skipLocked: true })
      )[0];
    try {
      const what = await asSystem(services, where, who, async (ctx) =>
        (await still(ctx, over)) ? "keys.erase" : (await still(ctx, due)) ? "keys.rotate" : undefined,
      );
      if (what)
        await asSystem(services, where, { ...who, action: what }, async (ctx) => {
          const row = await still(ctx, what === "keys.erase" ? over : due);
          if (!row) return;
          if (what === "keys.rotate") return void (await rotate(ctx, row));
          await ctx.tx.delete(kmsKeys).where(eq(kmsKeys.id, id));
          ctx.note({ target: row.name });
        });
    } catch (error) {
      services.log.error("A key could not be rotated or removed. It is tried again", { key: id, error });
    }
  }
}
