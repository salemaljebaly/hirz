import { isSecret } from "@hirz/contracts";
import type { z } from "zod";

type Kind =
  "text" | "lines" | "number" | "toggle" | "choice" | "list" | "certificates" | "headers" | "claims" | "source";
export type SettingsField = {
  name: string;
  kind: Kind;
  secret: boolean;
  /** Has to be filled in, or is worth a thought although it may stay empty. */
  main: boolean;
  needed: boolean;
  usual: unknown;
  choices: string[];
  /** A name may stand here as it is, and not only a secret that holds it. */
  free: boolean;
  /** The other service knows what there is to choose from. */
  picked: boolean;
};
export type Draft = Record<string, string | boolean>;
type Inner = {
  type: string;
  innerType?: z.ZodType;
  element?: z.ZodType;
  valueType?: z.ZodType;
  entries?: Record<string, string>;
  options?: z.ZodType[];
};
const core = (type: z.ZodType): z.ZodType => {
  const { innerType } = type.def as unknown as Inner;
  return innerType ? core(innerType) : type;
};
const marked = (type: z.ZodType, mark: string): boolean => {
  if (type.meta()?.[mark]) return true;
  const { innerType } = type.def as unknown as Inner;
  return !!innerType && marked(innerType, mark);
};
/** Where a value comes from is a union of the ways to say it, which are objects. */
const waysOf = (type: z.ZodType): z.ZodType[] =>
  ((core(type).def as unknown as Inner).options ?? []).flatMap((one) => [one, ...waysOf(one)]);
function kindOf(type: z.ZodType): Kind {
  const inner = core(type);
  const def = inner.def as unknown as Inner;
  if (def.type === "boolean") return "toggle";
  if (def.type === "number") return "number";
  if (def.type === "enum") return "choice";
  if (def.type === "union" && waysOf(type).some((one) => core(one).def.type === "object")) return "source";
  if (def.type === "array") return marked(def.element!, "x-lines") ? "certificates" : "list";
  if (def.type === "record")
    return (core(def.valueType!).def as unknown as Inner).type === "array" ? "claims" : "headers";
  return marked(type, "x-lines") ? "lines" : "text";
}

/** The form for a settings schema is read from the schema, so a new kind of service needs no form of its own. */
export function fieldsOf(type: z.ZodType): SettingsField[] {
  const { shape } = type as z.ZodObject;
  const shown = Object.entries(shape).filter(([, field]) => !marked(field as z.ZodType, "x-own"));
  return shown.map(([name, given]) => {
    const field = given as z.ZodType;
    const empty = field.safeParse(undefined);
    return {
      name,
      kind: kindOf(field),
      secret: isSecret(field),
      needed: !empty.success,
      main: !empty.success || marked(field, "x-main"),
      usual: empty.data,
      choices: Object.values((core(field).def as unknown as Inner).entries ?? {}),
      picked: marked(field, "x-picked"),
      free: waysOf(field).some((one) => core(one).def.type === "string"),
    };
  });
}

const pairs = (value: object, join: (value: unknown) => string, between: string) =>
  Object.entries(value)
    .map(([name, item]) => `${name}${between}${join(item)}`)
    .join("\n");
function toText({ kind }: SettingsField, value: unknown): string | boolean {
  if (kind === "toggle") return value === true;
  if (value === undefined || value === null) return "";
  if (kind === "list" || kind === "certificates") return (value as string[]).join("\n");
  if (kind === "claims") return pairs(value as object, (list) => (list as string[]).join(", "), " = ");
  if (kind === "headers") return pairs(value as object, String, ": ");
  if (kind === "source") return JSON.stringify(value);
  return String(value);
}
export const toDraft = (fields: SettingsField[], settings: Record<string, unknown> = {}): Draft =>
  Object.fromEntries(fields.map((field) => [field.name, toText(field, settings[field.name] ?? field.usual)]));

const lines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
const split = (line: string, at: string): [string, string] => {
  const place = line.indexOf(at);
  return place < 0 ? [line, ""] : [line.slice(0, place).trim(), line.slice(place + 1).trim()];
};
/** What the server gets. An empty field is left out: it means the usual value, or the secret that is kept. */
export function toSettings(fields: SettingsField[], draft: Draft): Record<string, unknown> {
  const read = ({ kind, name }: SettingsField): unknown => {
    const given = draft[name];
    if (typeof given === "boolean") return given;
    const text = given?.trim();
    if (!text) return;
    if (kind === "number") return Number(text);
    if (kind === "source") return JSON.parse(text);
    if (kind === "list") return lines(text);
    if (kind === "certificates") return text.match(/-----BEGIN [\s\S]*?-----END [^-]+-----/g) ?? [text];
    if (kind === "headers") return Object.fromEntries(lines(text).map((line) => split(line, ":")));
    if (kind === "claims")
      return Object.fromEntries(
        lines(text).map((line) => {
          const [name, values] = split(line, "=");
          return [
            name,
            values
              .split(",")
              .map((value) => value.trim())
              .filter(Boolean),
          ];
        }),
      );
    return text;
  };
  return Object.fromEntries(
    fields.map((field) => [field.name, read(field)]).filter(([, value]) => value !== undefined),
  );
}

/** Where the words of a field may be, `dynamic_redis_keys` before `dynamic_keys` before `keys`. */
export const wordsFor = (of: string, name: string) => [`${of}_${name}`, `${of.split("_")[0]}_${name}`, name];
