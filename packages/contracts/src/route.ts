import type { Action } from "@hirz/permissions";
import { z } from "zod";

/**
 * One route of the API. The server, the clients, the OpenAPI file and the
 * tools for agents are all made from these objects, so they cannot disagree.
 */
export type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
/** `server` is for the people who run this server, whatever organisation they are in. */
export type Access = "public" | "signed-in" | "server" | Action;
type Shape = z.ZodRawShape;

export type RouteOptions<Q extends Shape, B extends z.ZodType, R extends z.ZodType> = {
  summary: string;
  access: Access;
  query?: Q;
  body?: B;
  response: R;
  /** What an agent may do with it: read, write, ask a person first, or never. */
  agent?: "read" | "write" | "confirm" | "never";
  /** The answer holds secret values. Agents get it masked, and logs never see it. */
  sensitive?: boolean;
  status?: 200 | 201;
  /** Harmless and too frequent for the audit log. `names-only` is written down once values are asked for. */
  quiet?: boolean | "names-only";
  /** May take minutes before the first byte of the answer. */
  slow?: boolean;
};
export type Route<
  P extends string = string,
  Q extends Shape = Shape,
  B extends z.ZodType = z.ZodType,
  R extends z.ZodType = z.ZodType,
> = RouteOptions<Q, B, R> & { method: Method; path: P };

type ParamNames<P extends string> = P extends `${string}{${infer Name}}${infer Rest}` ? Name | ParamNames<Rest> : never;
export type Params<R extends Route> = { [K in ParamNames<R["path"]>]: string };
export type Query<R extends Route> = R extends Route<string, infer Q> ? z.output<z.ZodObject<Q>> : never;
export type QueryInput<R extends Route> = R extends Route<string, infer Q> ? z.input<z.ZodObject<Q>> : never;
type BodyOf<R extends Route> = R extends { body?: infer B } ? Extract<B, z.ZodType> : never;
export type Body<R extends Route> = [BodyOf<R>] extends [never] ? undefined : z.output<BodyOf<R>>;
export type BodyInput<R extends Route> = [BodyOf<R>] extends [never] ? undefined : z.input<BodyOf<R>>;
export type Answer<R extends Route> = z.output<R["response"]>;
export type AnswerInput<R extends Route> = z.input<R["response"]>;

function make(method: Method) {
  return <const P extends string, R extends z.ZodType, Q extends Shape = {}, B extends z.ZodType = never>(
    path: P,
    options: RouteOptions<Q, B, R>,
  ): Route<P, Q, B, R> => ({ method, path, ...options });
}
export const get = make("GET");
export const post = make("POST");
export const patch = make("PATCH");
export const put = make("PUT");
export const del = make("DELETE");

/** An answer that is a file, sent as it is made and not kept in memory. */
export const file = z.custom<Response>((value) => value instanceof Response);
export const done = z.object({ done: z.literal(true) });
export const page = <T extends z.ZodType>(item: T) =>
  z.object({
    items: z.array(item),
    next: z.string().nullable().describe("Pass it as `after` to get the next page."),
  });
export const paging = {
  limit: z.coerce.number().int().min(1).max(200).default(50),
  after: z.string().max(200).optional(),
};
export const flag = z.union([z.boolean(), z.stringbool()]).default(false);
export const id = z.uuid();
export const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "Use small letters, digits and dashes.");
export const name = z.string().trim().min(1).max(100);
export const when = z.iso.datetime({ offset: true });

/** Marks a field that holds a secret. Clients for agents and terminals cover it unless it is asked for. */
export const secret = <T extends z.ZodType>(type: T): T => type.meta({ "x-secret": true });
export const isSecret = (type: z.ZodType | undefined): boolean => {
  if (!type) return false;
  if (type.meta()?.["x-secret"]) return true;
  return isSecret((type.def as { innerType?: z.ZodType }).innerType);
};
/** Marks a field whose values another service can list, so a person picks instead of typing. */
export const picked = <T extends z.ZodType>(type: T): T => type.meta({ ...type.meta(), "x-picked": true });
/** A certificate or a key, as the text that every tool writes. */
export const pem = z
  .string()
  .trim()
  .max(100_000)
  .startsWith("-----BEGIN ", "Paste a PEM block.")
  .meta({ "x-lines": true });
/** Marks a field that everybody has to think about, although it may be left empty. Forms show it in easy mode too. */
export const main = <T extends z.ZodType>(type: T): T => type.meta({ ...type.meta(), "x-main": true });
/** Marks what a connection made for itself, such as a key. No form shows it. */
export const ownMade = <T extends z.ZodType>(type: T): T => type.meta({ ...type.meta(), "x-own": true });
export const isOwnMade = (type: z.ZodType) => !!type.meta()?.["x-own"];
export const covered = "••••••••";
type Inner = {
  type: string;
  element?: z.ZodType;
  innerType?: z.ZodType;
  options?: z.ZodType[];
  valueType?: z.ZodType;
  shape?: Record<string, z.ZodType>;
};

/** The same answer with every secret field covered. An empty value and a missing one stay as they are. */
export function cover(type: z.ZodType, value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (type.meta()?.["x-secret"]) return value === "" ? "" : covered;
  const def = type.def as unknown as Inner;
  if (def.innerType) return cover(def.innerType, value);
  if (def.type === "array" && Array.isArray(value)) return value.map((item) => cover(def.element!, item));
  if (def.type === "record")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cover(def.valueType!, v)]));
  if (def.type === "object") {
    const { shape = {} } = def;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shape[k] ? cover(shape[k], v) : v]));
  }
  if (def.type === "union")
    return cover(def.options!.find((option) => option.safeParse(value).success) ?? def.options![0]!, value);
  return value;
}
