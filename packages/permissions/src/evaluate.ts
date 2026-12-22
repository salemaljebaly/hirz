import type { Action } from "./actions";

/**
 * One rule. An empty narrowing means "everywhere". `${name}` inside a pattern
 * is replaced with the attribute of the person or machine.
 */
export type Rule = {
  effect: "allow" | "deny";
  actions: string[];
  environments?: string[] | undefined;
  paths?: string[] | undefined;
  names?: string[] | undefined;
  tags?: string[] | undefined;
};
export type Place = { environment?: string; path?: string; name?: string; tags?: string[] };

const compiled = new Map<string, RegExp>();
/** `*` stays inside one folder, `**` crosses folders. Nothing else is special. */
export function matches(pattern: string, value: string): boolean {
  let expression = compiled.get(pattern);
  if (!expression) {
    const source = pattern
      .split(/(\/\*\*$|\*\*|\*)/)
      .map((part) =>
        part === "/**"
          ? "(?:/.*)?"
          : part === "**"
            ? ".*"
            : part === "*"
              ? "[^/]*"
              : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      )
      .join("");
    expression = new RegExp(`^${source}$`, "s");
    if (compiled.size > 5000) compiled.clear();
    compiled.set(pattern, expression);
  }
  return expression.test(value);
}

const actionMatches = (rule: Rule, action: string) =>
  rule.actions.some((a) => a === "*" || a === action || (a.endsWith(".*") && action.startsWith(a.slice(0, -1))));

/**
 * `undefined` means the question was asked without a place. An allow rule that
 * is narrowed then says yes ("somewhere"), a deny rule that is narrowed says
 * nothing: the exact question is asked again for each row.
 */
function applies(rule: Rule, place: Place): boolean {
  const whenUnknown = rule.effect === "allow";
  const one = (patterns: string[] | undefined, value: string | undefined) =>
    !patterns?.length || (value === undefined ? whenUnknown : patterns.some((p) => matches(p, value)));
  const tagged =
    !rule.tags?.length || (place.tags === undefined ? whenUnknown : rule.tags.some((tag) => place.tags?.includes(tag)));
  return (
    one(rule.environments, place.environment) && one(rule.paths, place.path) && one(rule.names, place.name) && tagged
  );
}

/** A deny always wins, in whatever order the rules come. */
export function can(rules: readonly Rule[], action: Action, place: Place = {}): boolean {
  let allowed = false;
  for (const rule of rules) {
    if (!actionMatches(rule, action) || !applies(rule, place)) continue;
    if (rule.effect === "deny") return false;
    allowed = true;
  }
  return allowed;
}

/** Fills attributes in. A missing one removes an allow, and widens a deny to everything. */
export function withAttributes(rules: readonly Rule[], attributes: Record<string, string>): Rule[] {
  return rules.flatMap((rule) => {
    let missing = false;
    const fill = (patterns: string[] | undefined) =>
      patterns?.map((pattern) =>
        pattern.replace(/\$\{([\w.-]+)\}/g, (_, name: string) => {
          const value = attributes[name];
          // A star inside an attribute must stay a letter, not become a pattern.
          if (value === undefined || /[*/]/.test(value)) missing = true;
          return value ?? "";
        }),
      );
    const filled: Rule = {
      ...rule,
      environments: fill(rule.environments),
      paths: fill(rule.paths),
      names: fill(rule.names),
      tags: fill(rule.tags),
    };
    if (!missing) return [filled];
    return rule.effect === "allow" ? [] : [{ effect: "deny", actions: rule.actions } satisfies Rule];
  });
}

const covers = (own: string[] | undefined, given: string[] | undefined) => {
  if (!own?.length) return true;
  if (!given?.length) return own.some((p) => p === "*" || p === "**" || p === "/**");
  return given.every((g) =>
    own.some(
      (o) =>
        o === g ||
        o === "**" ||
        o === "/**" ||
        (o === "*" && !g.includes("/")) ||
        (o.endsWith("/**") &&
          !o.slice(0, -3).includes("*") &&
          (g === o.slice(0, -3) || g.startsWith(o.slice(0, -2)))) ||
        (!g.includes("*") && matches(o, g)),
    ),
  );
};
const sameList = (a: string[] | undefined, b: string[] | undefined) =>
  JSON.stringify([...(a ?? [])].sort()) === JSON.stringify([...(b ?? [])].sort());

/** What a role holds that its giver does not. Empty means the giver may give it. */
export function beyond(own: readonly Rule[], given: readonly Rule[], all: readonly string[]): string[] {
  const missing = new Set<string>();
  for (const action of all) {
    const allows = given.filter((r) => r.effect === "allow" && actionMatches(r, action));
    if (!allows.length) continue;
    const ownAllows = own.filter((r) => r.effect === "allow" && actionMatches(r, action));
    const ownDenies = own.filter((r) => r.effect === "deny" && actionMatches(r, action));
    const allowed = allows.every((g) =>
      ownAllows.some(
        (o) =>
          covers(o.environments, g.environments) &&
          covers(o.paths, g.paths) &&
          covers(o.names, g.names) &&
          (!o.tags?.length || (!!g.tags?.length && g.tags.every((tag) => o.tags?.includes(tag)))),
      ),
    );
    const denied = ownDenies.every((o) =>
      given.some(
        (g) =>
          g.effect === "deny" &&
          actionMatches(g, action) &&
          (["environments", "paths", "names", "tags"] as const).every((k) => !g[k]?.length || sameList(g[k], o[k])),
      ),
    );
    if (!allowed || !denied) missing.add(action);
  }
  return [...missing];
}
