import type { MigrationSource } from "@hirz/contracts";
import { empty, type Found, type FoundSecret } from "../tree";

type Layout = Pick<MigrationSource<"hashicorp-vault">, "layout" | "environment">;
/** One thing in a tool that knows folders at most: a single value, or an object of values. */
export type Loose = {
  /** Where it is, such as `prod/api/db`. */
  path: string;
  content: string | Record<string, unknown>;
  comment?: string | undefined;
  metadata?: Record<string, string> | undefined;
};
const asText = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));
export const objectIn = (text: string): Record<string, unknown> | undefined => {
  if (!text.trimStart().startsWith("{")) return undefined;
  try {
    const found = JSON.parse(text);
    return found && typeof found === "object" && !Array.isArray(found) && Object.keys(found).length ? found : undefined;
  } catch {
    return undefined;
  }
};

/** Puts loose things into environments and folders. An object becomes a folder with one secret for each field. */
export function layOut(name: string, list: Loose[], { layout, environment }: Layout): Found {
  const found = empty(name);
  const slugs = new Set<string>();
  const places = new Map<string, FoundSecret[]>();
  const add = (parts: string[], secret: Omit<FoundSecret, "environment" | "path">) => {
    const [first, ...rest] = parts;
    const own = layout === "first-folder" && first !== undefined;
    const at = { environment: own ? first : environment, path: `/${(own ? rest : parts).join("/")}` };
    slugs.add(at.environment);
    const key = `${at.environment}:${at.path}`;
    places.set(key, [...(places.get(key) ?? []), { ...at, ...secret }]);
  };
  for (const { path, content, ...about } of list) {
    const parts = path.split("/").filter(Boolean);
    if (typeof content === "string")
      add(parts.slice(0, -1), { name: parts.at(-1) ?? "VALUE", value: content, ...about });
    else {
      for (const [field, value] of Object.entries(content)) {
        add(parts, { name: field, value: asText(value), ...about });
        if (typeof value !== "string") found.leftovers.push({ kind: "value-type", name: `${path}/${field}` });
      }
    }
  }
  // A value and an object may end up in the same folder under the same name. Then both are kept.
  for (const list of places.values()) {
    const taken = new Set<string>();
    for (const secret of list) {
      const wish = secret.name;
      for (let i = 2; taken.has(secret.name); i++) secret.name = `${wish}_${i}`;
      taken.add(secret.name);
      found.secrets.push(secret);
    }
  }
  if (!slugs.size) slugs.add(environment);
  found.environments = [...slugs].sort().map((slug) => ({ slug, name: slug }));
  return found;
}
