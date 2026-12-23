import {
  type AccountKind,
  type AccountRules,
  type AccountSettings,
  accountKinds,
  AccountRules as accountRules,
  Source,
} from "@hirz/contracts";
import { accountSessions, dynamicSecrets, environments, folders, type logins, rotations, secrets } from "@hirz/db";
import { can } from "@hirz/permissions";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { projectRules, standing } from "../../core/access";
import type { Actor, Context } from "../../core/context";
import { readerFor, sourcesIn } from "../agent-work/sources";
import { heldFor } from "../dynamic/held";
import { environmentOf } from "../secrets/places";

export type Login = typeof logins.$inferSelect;
export type SessionRow = typeof accountSessions.$inferSelect;
export const rulesOf = (row: { rules: Record<string, unknown> }): AccountRules => accountRules.parse(row.rules);
export const shapeOf = (kind: AccountKind) => accountKinds[kind].shape;
/** Whoever sees these learns nothing that opens a door. */
const open = new Set(["username", "keyId", "clientId"]);
export const heldPlace = (id: string) => ({ "account-session": id });

/** The settings of an account with the values in the places of their sources. */
type Filled<T> = { [K in keyof T]: Source extends T[K] ? Exclude<T[K], Source> | string : T[K] };
export type Opened<K extends AccountKind = AccountKind> = {
  kind: K;
  settings: Filled<AccountSettings<K>>;
  /** What must not come back in any form. */
  hide: string[];
  /** Only what came from a source, for somebody who may see it. */
  fields: Record<string, { value: string; secret: boolean }>;
};
type Look = (source: Source) => Promise<string>;
export async function fill<K extends AccountKind>(kind: K, settings: unknown, look: Look): Promise<Opened<K>> {
  const typed = accountKinds[kind].settings.parse(settings) as Record<string, unknown>;
  const filled: Record<string, unknown> = {};
  const fields: Opened["fields"] = {};
  for (const [name, value] of Object.entries(typed)) {
    const source = Source.safeParse(value);
    if (!source.success || typeof value !== "object") {
      filled[name] = value;
      continue;
    }
    const found = await look(source.data);
    filled[name] = found;
    fields[name] = { value: found, secret: !open.has(name) };
  }
  const hide = Object.values(fields).flatMap(({ value, secret }) => (secret ? [value] : []));
  return { kind, settings: filled as Opened<K>["settings"], hide, fields };
}

/** Values for whoever has the session, from the folders that were allowed when the account was set up. */
export function lookIn(ctx: Context, { reads }: Pick<Login, "reads">, held: Awaited<ReturnType<typeof heldFor>>): Look {
  // The one value that everybody shares counts here. Nobody signs in with a value of their own.
  const reader = readerFor(ctx, reads, { personal: false });
  return async (source) => {
    if ("dynamic" in source) return held.part(source.dynamic, source.part, reads);
    return reader.value(await reader.named(await environmentOf(ctx, source.environment), source.path, source.secret));
  };
}
/** The credential of a session, as it is now. */
export async function openFor(ctx: Context, login: Login, session: SessionRow): Promise<Opened> {
  const { tx } = ctx;
  const mine = eq(accountSessions.id, session.id);
  const held = await heldFor(ctx, {
    place: heldPlace(session.id),
    until: session.endsAt,
    read: async () =>
      (await tx.select({ held: accountSessions.held }).from(accountSessions).where(mine).for("update"))[0]?.held,
    keep: (sealed) => tx.update(accountSessions).set({ held: sealed }).where(mine),
  });
  const opened = await fill(login.kind as AccountKind, login.settings, lookIn(ctx, login, held));
  await held.keep();
  return opened;
}

export const actorOf = (session: SessionRow): Actor => ({
  kind: session.holderKind as Actor["kind"],
  principal: { kind: session.principalKind as "user" | "machine", id: session.principalId },
  ...{ id: session.holderId, name: session.holderName, email: null, secondFactor: null, limits: null },
  ...(session.tokenId && { tokenId: session.tokenId }),
});
export const placeOf = ({ environment, path, name }: { environment: string; path: string; name: string }) => ({
  ...{ environment, path, name },
});
/** Whether whoever has the session could still start it. */
export async function stillMay(ctx: Context, session: SessionRow): Promise<boolean> {
  const { tx } = ctx;
  const actor = actorOf(session);
  if (session.tokenId) {
    const { rows } = await tx.execute(sql`
      with recursive line as (
        select id, parent_id, revoked_at, expires_at from tokens where id::text = ${session.tokenId}
        union all select t.id, t.parent_id, t.revoked_at, t.expires_at from tokens t join line on t.id = line.parent_id
      ) select from line having count(*) = 0 or bool_or(revoked_at is not null or expires_at <= now())`);
    if (rows.length) return false;
  }
  const own = await standing(tx, actor).catch(() => undefined);
  if (!own) return false;
  const rules = await projectRules(tx, actor, own, session.projectId);
  return can(rules, "sessions.start", placeOf({ ...session, name: session.accountName }));
}

/** The settings without those that only say who one is. */
export const onlySecret = (settings: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(settings).filter(([name]) => !open.has(name)));
/** What makes a new credential, for each place that the settings point at. */
export async function changersOf(ctx: Context, settings: unknown) {
  const all = sourcesIn(settings);
  const names = all.flatMap((source) => ("dynamic" in source ? [source.dynamic] : []));
  const { tx, project } = ctx;
  const dynamic = names.length
    ? await tx
        .select({ name: dynamicSecrets.name })
        .from(dynamicSecrets)
        .where(and(eq(dynamicSecrets.projectId, project.row.id), inArray(dynamicSecrets.name, [...new Set(names)])))
    : [];
  const rotated: { id: string; name: string; rotatedAt: Date | null }[] = [];
  let secret = false;
  for (const source of all) {
    if ("dynamic" in source) continue;
    const [found] = await tx
      .select({ id: rotations.id, name: rotations.name, rotatedAt: rotations.rotatedAt })
      .from(secrets)
      .innerJoin(folders, eq(folders.id, secrets.folderId))
      .innerJoin(environments, eq(environments.id, folders.environmentId))
      .innerJoin(rotations, sql`${secrets.managedBy} = 'rotation:' || ${rotations.id}`)
      .where(
        and(
          eq(environments.projectId, project.row.id),
          eq(environments.slug, source.environment),
          eq(folders.path, source.path),
          eq(secrets.name, source.secret),
          isNull(secrets.deletedAt),
        ),
      );
    if (found && !rotated.some(({ id }) => id === found.id)) rotated.push(found);
    secret ||= !found;
  }
  return { leases: dynamic.length > 0, rotations: rotated, unmanaged: secret };
}
