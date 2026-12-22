import { z } from "zod";
import { Refusal } from "./errors";

type Shape = Record<string, z.ZodType>;
const shapeOf = (type: z.ZodType): Shape => (type instanceof z.ZodObject ? (type.shape as Shape) : {});
const isSecret = (type: z.ZodType | undefined): boolean => {
  if (!type) return false;
  if (type.meta()?.["x-secret"]) return true;
  const { innerType } = type.def as { innerType?: z.ZodType };
  return isSecret(innerType);
};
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
