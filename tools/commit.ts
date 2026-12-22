/** Run by the `commit-msg` hook: one conventional line, plain words, and no names of other projects or assistants. */
import { check } from "./guard";

const shape = /^(feat|fix|docs|chore|refactor|perf|test|ci|build|revert)(\([a-z0-9-]+\))?!?: \S.*$/;

export function problemsOf(message: string): string[] {
  const lines = message
    .split("\n")
    .filter((line) => !line.startsWith("#"))
    .join("\n")
    .trim()
    .split("\n");
  const [first = ""] = lines;
  return [
    !shape.test(first) && "The first line has to look like `feat(api): add folders`.",
    first.length > 120 && "The line is longer than 120 characters.",
    lines.length > 1 && "One line only: no body and no co-author.",
    check("commit", first).length > 0 && "It names another project or an assistant.",
  ].filter((problem): problem is string => !!problem);
}

if (import.meta.main) {
  const problems = problemsOf(await Bun.file(process.argv[2] ?? "").text());
  for (const problem of problems) console.error(problem);
  process.exit(problems.length ? 1 : 0);
}
