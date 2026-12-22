import { expect, test } from "bun:test";
import * as fc from "fast-check";
import {
  type Action,
  beyond,
  can,
  matches,
  organizationActions,
  projectActions,
  projectRoles,
  type Rule,
  withAttributes,
} from "./index";

const environments = ["dev", "staging", "prod"];
const paths = ["/", "/api", "/api/db", "/web", "/api-old"];
const actions = ["secrets.list", "secrets.read", "secrets.write"] as const;
const pathPatterns = ["/**", "/", "/api", "/api/**", "/*", "/web"];
const some = <T>(items: readonly T[]) => fc.option(fc.subarray([...items], { minLength: 1 }), { nil: undefined });
const rule: fc.Arbitrary<Rule> = fc.record({
  effect: fc.constantFrom("allow" as const, "deny" as const),
  actions: fc.subarray([...actions, "secrets.*"], { minLength: 1 }),
  environments: some([...environments, "*"]),
  paths: some(pathPatterns),
  tags: some(["critical", "public"]),
});
const place = fc.record({
  environment: fc.constantFrom(...environments),
  path: fc.constantFrom(...paths),
  name: fc.constant("KEY"),
  tags: fc.subarray(["critical", "public"]),
});

/** Slow and obvious: list every place a pattern names, by hand. */
const named: Record<string, string[]> = {
  "/**": paths,
  "/": ["/"],
  "/api": ["/api"],
  "/api/**": ["/api", "/api/db"],
  "/*": ["/", "/api", "/web", "/api-old"],
  "/web": ["/web"],
};
function obvious(rules: Rule[], action: string, at: { environment: string; path: string; tags: string[] }) {
  const hit = (r: Rule) =>
    (r.actions.includes(action) || r.actions.includes("secrets.*")) &&
    (!r.environments || r.environments.includes("*") || r.environments.includes(at.environment)) &&
    (!r.paths || r.paths.some((p) => named[p]!.includes(at.path))) &&
    (!r.tags || r.tags.some((t) => at.tags.includes(t)));
  const hits = rules.filter(hit);
  return hits.some((r) => r.effect === "allow") && !hits.some((r) => r.effect === "deny");
}

test("agrees with a slow, obvious evaluator, whatever the order of the rules", () => {
  fc.assert(
    fc.property(fc.array(rule, { maxLength: 6 }), place, fc.constantFrom(...actions), (rules, at, action) => {
      const expected = obvious(rules, action, at);
      return can(rules, action, at) === expected && can([...rules].reverse(), action, at) === expected;
    }),
    { numRuns: 20_000 },
  );
});

test("a role that its giver may give never allows what the giver cannot do", () => {
  fc.assert(
    fc.property(
      fc.array(rule, { maxLength: 4 }),
      fc.array(rule, { maxLength: 4 }),
      place,
      fc.constantFrom(...actions),
      (own, given, at, action) =>
        beyond(own, given, actions).length > 0 || !can(given, action, at) || can(own, action, at),
    ),
    { numRuns: 20_000 },
  );
});

test("patterns", () => {
  expect(matches("/api/**", "/api")).toBe(true);
  expect(matches("/api/**", "/api-old")).toBe(false);
  expect(matches("/*", "/api/db")).toBe(false);
  expect(matches("DB_*", "DB_URL")).toBe(true);
  expect(matches("a.c", "abc")).toBe(false);
});

test("reading a name and reading its value are separate", () => {
  const rules = projectRoles.find((r) => r.slug === "names-only")!.rules;
  expect(can(rules, "secrets.list")).toBe(true);
  expect(can(rules, "secrets.read")).toBe(false);
});

test("a missing attribute closes an allow and widens a deny", () => {
  const allow: Rule = { effect: "allow", actions: ["secrets.read"], paths: ["/teams/${team}/**"] };
  const at = (path: string) => ({ environment: "dev", path, name: "K", tags: [] });
  const read: Action = "secrets.read";
  expect(can(withAttributes([allow], { team: "pay" }), read, at("/teams/pay/x"))).toBe(true);
  expect(can(withAttributes([allow], { team: "pay" }), read, at("/teams/web"))).toBe(false);
  expect(can(withAttributes([allow], {}), read, at("/teams/pay"))).toBe(false);
  expect(can(withAttributes([allow], { team: "**" }), read, at("/teams/pay"))).toBe(false);
  const deny: Rule = { effect: "deny", actions: ["secrets.read"], paths: ["/teams/${team}"] };
  expect(can(withAttributes([{ effect: "allow", actions: ["*"] }, deny], {}), read, at("/x"))).toBe(false);
});

test("every action a built-in role names exists", () => {
  const all = Object.keys({ ...organizationActions, ...projectActions });
  for (const role of projectRoles) for (const r of role.rules) for (const a of r.actions) expect(all).toContain(a);
});
