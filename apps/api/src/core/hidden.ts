import { isSecret } from "@hirz/contracts";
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

/** Settings that say where a stored secret is sent. */
const targets = ["url", "host", "issuer", "address", "site", "endpoint", "tenant"];
/** A stored password was typed for one address. It is asked for again when the address changes. */
export function keepHidden(type: z.ZodType, before: Values, hidden: Values, next: Values): Values {
  if (!targets.some((name) => name in next && name in before && next[name] !== before[name]))
    return { ...hidden, ...next };
  const missing = secretFields(type).filter((name) => name in hidden && !(name in next));
  if (missing.length)
    throw new Refusal("invalid_request", "The address changed, so type the password again.", { fields: missing });
  return next;
}
