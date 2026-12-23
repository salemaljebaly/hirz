import { type AnyContract, contract, cover, type Route } from "@hirz/contracts";
import { z } from "zod";
import { command, readInput } from "../command";
import { put, usage } from "../output";

const routes = Object.entries(contract as AnyContract).flatMap(([group, list]) =>
  Object.entries(list).map(([name, route]) => ({ id: `${group}.${name}`, route: route as Route })),
);

/** Text where the route takes text. Anything else, such as a number or a list, is written as JSON. */
function readField(type: z.ZodType, value: string): unknown {
  if (type.safeParse(value).success) return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** Everything the API can do, also what has no command of its own. */
export const call = command({
  name: "call",
  about: "Use any route of the API by its name. Without a name it lists them",
  takes: "[<route>] [<field>=<value> …]",
  options: {
    body: { type: "string", about: "The body as JSON, or - for standard input" },
    about: { type: "boolean", about: "Show the fields of the route" },
    get: { type: "string", about: "Print only this field of the answer, for scripts" },
  },
  examples: [
    "hirz call",
    "hirz call projects.grant --about",
    "hirz call projects.create name=Shop",
    `hirz call projects.create --body '{"name":"Shop"}'`,
  ],
  async run({ out, call: send, link, env, options: common }, [id, ...fields], { body, about, get, reveal = false }) {
    if (!id)
      return out.print(
        routes.map(({ id, route }) => ({
          id,
          method: route.method,
          path: route.path,
          summary: route.summary,
          permission: route.access,
        })),
        () =>
          out.table(
            routes.map(({ id, route }) => [id, route.summary]),
            ["ROUTE", ""],
          ),
      );
    const found = routes.find((r) => r.id === id);
    if (!found) throw usage(`There is no route ${id}. \`hirz call\` lists them.`);
    const { route } = found;
    if (about) {
      const schema = (type: z.ZodType) => z.toJSONSchema(type, { io: "input", unrepresentable: "any" });
      const it = {
        id,
        summary: route.summary,
        permission: route.access,
        path: [...route.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]),
        query: route.query && schema(z.object(route.query)),
        body: route.body && schema(route.body),
      };
      return out.print(it, JSON.stringify(it, null, 2));
    }
    const input: Record<string, unknown> & { query: Record<string, string> } = { query: {} };
    const params = [...route.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
    const defaults: Record<string, string | undefined> = {
      project: common.project ?? env.HIRZ_PROJECT ?? link?.project,
    };
    for (const name of params) if (defaults[name]) input[name] = defaults[name];
    if (route.query && "environment" in route.query && (common.environment ?? link?.environment))
      input.query.environment = (common.environment ?? link?.environment)!;
    const inBody = route.body instanceof z.ZodObject ? (route.body.shape as Record<string, z.ZodType>) : {};
    const given: Record<string, unknown> = {};
    for (const field of fields) {
      const at = field.indexOf("=");
      if (at < 1) throw usage(`${field} is not a field with a value, like limit=10.`);
      const [name, value] = [field.slice(0, at), field.slice(at + 1)];
      if (params.includes(name)) input[name] = value;
      else if (route.query && name in route.query) input.query[name] = value;
      else if (name in inBody) given[name] = readField(inBody[name]!, value);
      else throw usage(`${id} has no field ${name}. \`hirz call ${id} --about\` shows them.`);
    }
    const missing = params.filter((name) => !input[name]);
    if (missing.length) throw usage(`${id} needs ${missing.map((name) => `${name}=…`).join(" ")}`);
    if (route.query && "reveal" in route.query && reveal) input.query.reveal = "true";
    if (body) {
      try {
        input.body = JSON.parse(body === "-" ? await readInput() : body);
      } catch {
        throw usage("The body is not valid JSON.");
      }
    }
    if (Object.keys(given).length) input.body = { ...(input.body as object | undefined), ...given };
    const answer = await (send as (route: Route, input: unknown) => Promise<unknown>)(route, input);
    if (answer instanceof Response) {
      for await (const part of answer.body ?? []) await put("stdout", part);
      return;
    }
    const shown = reveal ? answer : cover(route.response, answer);
    if (get === undefined) return out.print(shown, JSON.stringify(shown, null, 2));
    const value = (shown as Record<string, unknown> | null)?.[get];
    if (value === undefined)
      throw usage(`The answer has no field ${get}. It was: ${Object.keys(shown as object).join(", ")}.`);
    out.print(value, typeof value === "string" ? value : JSON.stringify(value));
  },
});
