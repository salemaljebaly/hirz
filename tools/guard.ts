/**
 * Rules a reviewer should not have to remember. Each one has a test that
 * proves it fires. `bun run guard` checks every tracked file.
 */
export type Problem = { file: string; line: number; rule: string };

/** Other projects and products are named only where the reader needs them: moving from them, and sending secrets to them. */
const names = /\b(claude|codex|copilot|infisical|openship)\b/i;
const namesAllowedIn =
  /^(docs\/commands\.md$|docs\/(ar\/)?(migrate|compare)\/|packages\/migrate\/|packages\/contracts\/src\/(connections|syncs|migrations)\.ts$|packages\/contracts\/openapi\.json$|ci\/github\/dist\/|packages\/providers\/src\/(index|services\/(index|infisical))\.ts$|tests\/support\/services\/|tests\/servers\/|tests\/accept\/migrate-from-|THIRD_PARTY_NOTICES\.md$|tools\/guard(\.test)?\.ts$)/;
const testFile = /\.(test|spec|pw)\.tsx?$/;

const rules: { rule: string; applies: (file: string) => boolean; pattern: RegExp }[] = [
  {
    rule: "names another project or an AI assistant",
    applies: (file) => !namesAllowedIn.test(file),
    pattern: names,
  },
  {
    rule: "switches a test off",
    applies: (file) => testFile.test(file) && !file.startsWith("tools/"),
    pattern: /\b(test|it|describe)\.(skip|only|todo|failing)\b/,
  },
  {
    rule: "switches the type checker off",
    applies: (file) => /\.tsx?$/.test(file) && !file.startsWith("tools/"),
    pattern: /@ts-(ignore|nocheck)/,
  },
  {
    rule: "holds a private key",
    applies: () => true,
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  },
  {
    rule: "reads an environment variable outside the config package",
    applies: (file) =>
      /^(apps|packages)\/(?!(config|sdk)\/|web\/next\.config\.ts$).*\.tsx?$/.test(file) && !testFile.test(file),
    pattern: /\bprocess\.env\b|\bBun\.env\b/,
  },
  {
    // Bun 1.5.0 sends the beginning twice when the pipe is full. `put` of the command line does it right.
    rule: "writes to a pipe with Bun.write",
    applies: (file) => /\.tsx?$/.test(file) && !file.startsWith("tools/"),
    pattern: /Bun\.write\(Bun\.std/,
  },
];

export function check(file: string, text: string): Problem[] {
  const active = rules.filter((rule) => rule.applies(file));
  return text
    .split("\n")
    .flatMap((content, index) =>
      active.filter((rule) => rule.pattern.test(content)).map(({ rule }) => ({ file, line: index + 1, rule })),
    );
}

if (import.meta.main) {
  const list = Bun.spawnSync(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  if (!list.success) throw new Error(list.stderr.toString());
  const problems: Problem[] = [];
  for (const file of list.stdout.toString().split("\0").filter(Boolean)) {
    const source = Bun.file(file);
    if (!(await source.exists()) || source.size > 2_000_000) continue;
    problems.push(...check(file, await source.text()));
  }
  for (const { file, line, rule } of problems) console.error(`${file}:${line} ${rule}`);
  process.exit(problems.length ? 1 : 0);
}
