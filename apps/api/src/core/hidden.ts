import { isOwnMade, isSecret } from "@hirz/contracts";
import type { Queries } from "@hirz/db";
import { z } from "zod";
import type { Services } from "./context";
import { Refusal } from "./errors";

type Shape = Record<string, z.ZodType>;
const shapeOf = (type: z.ZodType): Shape => (type instanceof z.ZodObject ? (type.shape as Shape) : {});
/** The fields of a settings schema that are kept sealed and never shown again. */
export const secretFields = (type: z.ZodType) =>
  Object.entries(shapeOf(type)).flatMap(([name, field]) => (isSecret(field) ? [name] : []));

/** Checks settings that a person typed. The answer names the field and the reason, never the value. */
export function readSettingsOf<T extends z.ZodType>(type: T, value: unknown): z.output<T> {
  const result = type.safeParse(value);
  if (result.success) return result.data;
  throw new Refusal("invalid_request", "The settings are not complete or not valid.", {
    problems: result.error.issues
      .slice(0, 20)
      .map((issue) => ({ field: ["settings", ...issue.path].join("."), problem: issue.message })),
  });
}

/** Splits settings into what may be shown and what is sealed. */
export function split(type: z.ZodType, value: Record<string, unknown>) {
  const names = new Set(secretFields(type));
  const pick = (wanted: boolean) =>
    Object.fromEntries(Object.entries(value).filter(([name, v]) => v !== undefined && names.has(name) === wanted));
  return { shown: pick(false), hidden: pick(true) };
}

type Values = Record<string, unknown>;
type Holder = { id: string; sealed: Buffer | null } | null | undefined;
const place = (id: string) => ({ use: "settings", id });
export async function openHidden(
  { keys }: Pick<Services, "keys">,
  tx: Queries,
  orgId: string,
  from: Holder,
): Promise<Values> {
  if (!from?.sealed) return {};
  return JSON.parse((await keys.openFor(tx, orgId, from.sealed, place(from.id))).toString("utf8"));
}
export const sealHidden = async (
  { keys }: Pick<Services, "keys">,
  tx: Queries,
  orgId: string,
  id: string,
  hidden: Values,
) => (Object.keys(hidden).length ? await keys.sealFor(tx, orgId, JSON.stringify(hidden), place(id)) : null);

/** Settings that say where a stored secret is sent, or how safely it gets there. */
export const places = [
  ...["url", "host", "hosts", "port", "srv", "brokers", "issuer", "address", "site", "endpoint", "domain"],
  ...["tenant", "tenantId", "tenancy", "account", "region", "organization", "tokenUrl", "revocationUrl"],
  ...["tls", "startTls", "ca", "hostKey", "mechanism", "directory"],
];
const samePlace = (a: Values, b: Values) =>
  places.every((name) => JSON.stringify(a[name] ?? null) === JSON.stringify(b[name] ?? null));
/** A secret goes only where it was typed for. Whoever sends it somewhere else has to know it. */
export function needTyped(hidden: Values, next: Values, why: string) {
  const fields = Object.keys(hidden).filter((name) => !(name in next));
  if (fields.length) throw new Refusal("invalid_request", why, { fields });
}
/** Settings with the stored secrets that were not typed again, as long as they lead to the same place. */
export function keepHidden(type: z.ZodType, before: Values, hidden: Values, next: Values): Values {
  // What is left out has its usual value, and that may be another place.
  const full = (values: Values) => {
    const result = type.safeParse({ ...hidden, ...values });
    return result.success ? (result.data as Values) : values;
  };
  // What the connection made for itself belongs to its place, and nobody could type it.
  const own = Object.entries(shapeOf(type)).flatMap(([name, field]) => (isOwnMade(field) ? [name] : []));
  const some = (values: Values, wanted: boolean) =>
    Object.fromEntries(Object.entries(values).filter(([name]) => own.includes(name) === wanted));
  const kept = { ...some(before, true), ...next };
  if (samePlace(full(before), full(kept))) return { ...hidden, ...kept };
  const typed = some(hidden, false);
  needTyped(typed, next, "The address changed, so type the password again.");
  return { ...typed, ...next };
}
/** Settings on top of shared ones. The shared secrets do not follow to a place of one's own. */
export function needOwn(shared: Values, sharedHidden: Values, own: Values) {
  if (!samePlace(shared, { ...shared, ...own }))
    needTyped(sharedHidden, own, "The address is not the shared one, so type the password for it.");
}
