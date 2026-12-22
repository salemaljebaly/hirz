import { z } from "zod";
import { ErrorBody } from "./errors";
import { file, type Route } from "./route";

export type AnyContract = Record<string, Record<string, Route>>;

/** The OpenAPI 3.1 description of a contract. */
export function toOpenApi(contract: AnyContract, version: string) {
  const schema = (type: z.ZodType, io: "input" | "output") => {
    const { $schema: _, ...rest } = z.toJSONSchema(type, { io, unrepresentable: "any" }) as Record<string, unknown>;
    return rest;
  };
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [group, routes] of Object.entries(contract)) {
    for (const [name, route] of Object.entries(routes)) {
      const query = Object.entries(route.query ?? {}).map(([key, type]) => ({
        name: key,
        in: "query",
        required: !(type as z.ZodType).safeParse(undefined).success,
        schema: schema(type as z.ZodType, "input"),
      }));
      const params = [...route.path.matchAll(/\{(\w+)\}/g)].map(([, key]) => ({
        name: key,
        in: "path",
        required: true,
        schema: { type: "string" },
      }));
      (paths[route.path] ??= {})[route.method.toLowerCase()] = {
        operationId: `${group}.${name}`,
        tags: [group],
        summary: route.summary,
        "x-permission": route.access,
        "x-agent": route.agent ?? "never",
        ...(route.sensitive && { "x-sensitive": true }),
        ...(route.access === "public" && { security: [] }),
        ...((query.length || params.length) && { parameters: [...params, ...query] }),
        ...(route.body && {
          requestBody: {
            required: true,
            content: { "application/json": { schema: schema(route.body, "input") } },
          },
        }),
        responses: {
          [route.status ?? 200]: {
            description: "Done",
            content:
              route.response === file
                ? { "application/octet-stream": { schema: { type: "string", format: "binary" } } }
                : { "application/json": { schema: schema(route.response, "output") } },
          },
          default: {
            description: "It was not done",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
        },
      };
    }
  }
  return {
    openapi: "3.1.0",
    info: { title: "Hirz", version, license: { name: "Apache-2.0", identifier: "Apache-2.0" } },
    security: [{ token: [] }, { session: [] }],
    paths,
    components: {
      schemas: { Error: schema(ErrorBody, "output") },
      securitySchemes: {
        token: { type: "http", scheme: "bearer" },
        session: { type: "apiKey", in: "cookie", name: "hirz.session_token" },
      },
    },
  };
}
