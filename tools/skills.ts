/** The working rules are only useful while they are true: every skill, path and command they name has to exist. */

import { existsSync } from "node:fs";
import { Glob } from "bun";

const root = `${import.meta.dir}/..`;

export function problemsOf(file: string, text: string, scripts: string[], exists: (path: string) => boolean): string[] {
  const problems: string[] = [];
  for (const [, code = ""] of text
    .replace(/```[\s\S]*?```/g, (block) =>
      block
        .split("\n")
        .slice(1, -1)
        .map((l) => `\`${l}\``)
        .join("\n"),
    )
    .matchAll(/`([^`\n]+)`/g)) {
    const script = code.match(/^bun run (?!--)([\w:-]+)/)?.[1];
    if (script && !scripts.includes(script)) problems.push(`${file}: there is no command \`${code}\``);
    // A path is what starts with a folder of this repository. Placeholders in <angle brackets> are not paths.
    const path = code.match(/^(?:apps|packages|tests|tools|docs|\.agents|\.githooks|deploy)\/[\w./()[\]@-]*$/)?.[0];
    if (path && !exists(path)) problems.push(`${file}: there is no \`${path}\``);
  }
  return problems;
}

if (import.meta.main) {
  const { scripts } = await Bun.file(`${root}/package.json`).json();
  const guide = await Bun.file(`${root}/AGENTS.md`).text();
  const skills = [...new Glob(".agents/skills/*/SKILL.md").scanSync({ cwd: root, dot: true })].sort();
  const problems = problemsOf("AGENTS.md", guide, Object.keys(scripts), (path) => existsSync(`${root}/${path}`));
  const named = [...guide.matchAll(/^\| .*\| `([a-z-]+)` +\|$/gm)].map((m) => m[1]!);
  for (const file of skills) {
    const name = file.split("/")[2]!;
    const text = await Bun.file(`${root}/${file}`).text();
    if (!text.startsWith(`---\nname: ${name}\ndescription: Use when `))
      problems.push(`${file}: the header needs its name and "Use when …"`);
    if (!named.includes(name)) problems.push(`AGENTS.md does not name the skill ${name}`);
    problems.push(...problemsOf(file, text, Object.keys(scripts), (path) => existsSync(`${root}/${path}`)));
  }
  for (const name of named)
    if (!skills.includes(`.agents/skills/${name}/SKILL.md`))
      problems.push(`AGENTS.md names the skill ${name}, which does not exist`);
  for (const problem of problems) console.error(problem);
  if (problems.length) process.exit(1);
  console.log(`${skills.length} skills, all true.`);
}
