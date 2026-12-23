import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { scratch } from "./scratch";

const root = join(import.meta.dir, "../..");
type Setting = {
  /** What stands in the guide for something of the reader, and what it is here. */
  replace?: Record<string, string>;
  env?: Record<string, string>;
  /** Programs that the reader has. */
  programs?: Record<string, string>;
  /** Only what stands below this heading, and in which folder, to go on where another part ended. */
  part?: string;
  folder?: string;
};

/**
 * Runs a page of the documentation as the script that it is. A block that begins
 * with the name of a file becomes that file, and every other `sh` block runs, one
 * after the other. Blocks of other languages, such as `bash`, are only shown.
 */
export async function runGuide(
  page: string,
  { replace = {}, env = {}, programs = {}, part, folder = scratch("hirz-guide") }: Setting,
) {
  const bin = join(folder, "bin");
  mkdirSync(bin, { recursive: true });
  const all = { hirz: `exec ${process.execPath} ${root}/apps/cli/src/main.ts "$@"`, ...programs };
  for (const [name, text] of Object.entries(all)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${text}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const whole = readFileSync(join(root, page), "utf8");
  const source = part ? whole.split(/^(?=## )/m).find((text) => text.startsWith(`## ${part}\n`)) : whole;
  if (!source) throw new Error(`${page} has no part ${part}.`);
  const lost = new Set(Object.keys(replace));
  const steps: string[] = [];
  for (const [, language, block] of source.matchAll(/^```(\w+)\n([\s\S]*?)^```$/gm)) {
    let text = block!;
    for (const [from, to] of Object.entries(replace)) {
      if (text.includes(from)) lost.delete(from);
      text = text.replaceAll(from, to);
    }
    const file = /^(?:#|\/\/) ([\w./-]+)\n/.exec(text);
    if (file) {
      const to = join(folder, file[1]!);
      mkdirSync(dirname(to), { recursive: true });
      writeFileSync(to, text.slice(file[0].length));
    } else if (language === "sh") steps.push(text);
  }
  if (lost.size) throw new Error(`${page} has nothing to replace for ${[...lost].join(", ")}.`);
  if (!steps.length) throw new Error(`${page} has nothing to run.`);

  const script = steps.map((step, i) => `printf "\\n@@ ${i}\\n"\n${step}`).join("\n");
  const child = Bun.spawn(["sh", "-euc", `exec 2>&1\n${script}`], {
    cwd: folder,
    env: { HOME: folder, HIRZ_NO_KEYCHAIN: "1", ...env, PATH: `${bin}:${process.env.PATH}` },
    stdin: "ignore",
    stdout: "pipe",
  });
  const said = await new Response(child.stdout).text();
  if ((await child.exited) !== 0) throw new Error(`${page} failed:\n${said.slice(-4000)}`);
  /** What each step said. */
  return said
    .split(/\n@@ \d+\n/)
    .slice(1)
    .map((text, i) => ({ step: steps[i]!, said: text }));
}

/** What an agent does in these tests: it uses the service, and shows all that it can see. */
export const agentProgram = (url: string) => `echo "my-agent $*"; curl -sS ${url}/v1/orders; echo; env`;
