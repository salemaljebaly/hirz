import { fingerprint } from "@hirz/crypto";
import { secretVersions, type ValidationRule, validationRules } from "@hirz/db";
import { matches } from "@hirz/permissions";
import { and, eq, inArray } from "drizzle-orm";
import { RE2JS } from "re2js";
import type { Context } from "../../core/context";
import { Refusal } from "../../core/errors";
import type { ProjectKeys } from "../../core/keys";
import type { Environment } from "./places";

/** RE2 runs in linear time, so no pattern can hold the server up. */
export function pattern(source: string): RE2JS {
  try {
    return RE2JS.compile(source);
  } catch {
    throw new Refusal(
      "invalid_request",
      `The pattern ${source} is not valid. Look-around and back-references are not supported.`,
    );
  }
}
const longest = 20_000;

function broken(rule: ValidationRule, name: string, value: string): string | undefined {
  if (rule.namePattern && !pattern(rule.namePattern).matcher(name).matches())
    return `the name has to match ${rule.namePattern}`;
  if (rule.prefix && !value.startsWith(rule.prefix)) return `the value has to start with ${rule.prefix}`;
  if (rule.minLength !== undefined && value.length < rule.minLength)
    return `the value needs ${rule.minLength} characters or more`;
  if (rule.maxLength !== undefined && value.length > rule.maxLength)
    return `the value may have ${rule.maxLength} characters at most`;
  if (rule.valuePattern) {
    if (value.length > longest) return `the value is too long to be checked against ${rule.valuePattern}`;
    if (!pattern(rule.valuePattern).matcher(value).matches()) return `the value has to match ${rule.valuePattern}`;
  }
}

export async function checkRules(
  ctx: Context,
  environment: Environment,
  items: { path: string; name: string; value: string; secretId: string }[],
  keys: ProjectKeys,
) {
  const rules = await ctx.tx.select().from(validationRules).where(eq(validationRules.projectId, environment.projectId));
  if (!rules.length) return;
  const problems: { name: string; rule: string; problem: string }[] = [];
  const once: { name: string; rule: string; print: Buffer }[] = [];
  for (const { name: title, environments, path, names, rule } of rules) {
    if (!environments.some((e) => matches(e, environment.slug))) continue;
    for (const item of items) {
      if (!matches(path, item.path) || !matches(names, item.name)) continue;
      const problem = broken(rule, item.name, item.value);
      if (problem) problems.push({ name: item.name, rule: title, problem });
      else if (rule.forbidReuse)
        once.push({
          name: item.name,
          rule: title,
          print: fingerprint(keys.fingerprintKey, item.value),
        });
    }
  }
  if (once.length) {
    const used = await ctx.tx
      .select({ print: secretVersions.fingerprint })
      .from(secretVersions)
      .where(
        and(
          eq(secretVersions.projectId, environment.projectId),
          inArray(
            secretVersions.fingerprint,
            once.map((o) => o.print),
          ),
        ),
      );
    const seen = new Set(used.map((u) => u.print.toString("hex")));
    for (const { name, rule, print } of once) {
      const hex = print.toString("hex");
      if (seen.has(hex)) problems.push({ name, rule, problem: "the value was used before in this project" });
      seen.add(hex);
    }
  }
  if (problems.length) {
    const [first] = problems;
    throw new Refusal("rule_broken", `${first!.name}: ${first!.problem} (rule "${first!.rule}").`, {
      problems: problems.slice(0, 50),
    });
  }
}
