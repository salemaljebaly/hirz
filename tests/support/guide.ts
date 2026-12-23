import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { scratch } from "./scratch";

const root = join(import.meta.dir, "../..");
type Block = { language: string; text: string };
/** Every sample of a page. Those inside a list lose what they are moved in by. */
export const blocksOf = (source: string): Block[] =>
  [...source.matchAll(/^( *)```(\w*)\n([\s\S]*?)^\1```$/gm)].map(([, before, language, text]) => ({
    language: language!,
    text: before ? text!.replaceAll(new RegExp(`^${before}`, "gm"), "") : text!,
  }));

/**
 * Which samples have been run, by what is in them: a sample that changed counts
 * as one that never ran. `bun run docs` lists those that are left.
 */
const ledger = join(root, "node_modules/.cache/hirz-docs");
const noteOf = ({ text }: Block) => join(ledger, new Bun.CryptoHasher("sha256").update(text).digest("hex"));
export const hasRun = (block: Block) => existsSync(noteOf(block));
export function ran(...blocks: Block[]) {
  mkdirSync(ledger, { recursive: true });
  for (const block of blocks) writeFileSync(noteOf(block), "");
}
/** The samples of a page in one language (those that begin with this), for a test that runs them itself. */
export function samples(page: string, language: string, beginning = "") {
  const found = blocksOf(readFileSync(join(root, page), "utf8")).filter(
    (one) => one.language === language && one.text.startsWith(beginning),
  );
  if (!found.length) throw new Error(`${page} has no sample in ${language}.`);
  ran(...found);
  return found.map(({ text }) => text);
}

type Setting = {
  /** What stands in the guide for something of the reader, and what it is here. */
  replace?: Record<string, string>;
  env?: Record<string, string>;
  /** Programs that the reader has. */
  programs?: Record<string, string>;
  /** Only what stands below this heading (an empty one: before the first), and in which folder, to go on where another part ended. */
  part?: string;
  /** What another test runs. */
  without?: string;
  folder?: string;
  /** Commands of `hirz` that never end by themselves. They stay until the guide is through and this has looked at them. */
  forever?: string[];
  look?: (logs: (command: string) => string) => Promise<unknown>;
  /** Hears everything that was said so far, each time that there is more. */
  hear?: (said: string) => void;
};

/**
 * Runs a page of the documentation as the script that it is. A block that begins
 * with the name of a file becomes that file, and every other `sh` block runs, one
 * after the other. Blocks in other languages are for another test.
 */
export async function runGuide(
  page: string,
  {
    replace = {},
    env = {},
    programs = {},
    part,
    without,
    folder = scratch("hirz-guide"),
    forever = [],
    look = async () => {},
    hear = () => {},
  }: Setting,
) {
  const bin = join(folder, "bin");
  mkdirSync(bin, { recursive: true });
  const cli = `${process.execPath} ${root}/apps/cli/src/main.ts "$@"`;
  const log = (command: string) => join(folder, `${command}.log`);
  const stays = `
case " ${forever.join(" ")} " in *" $1 "*)
  ${cli} > "${folder}/$1.log" 2>&1 &
  echo $! >> ${folder}/stays; sleep 3; kill -0 $! || { cat "${folder}/$1.log"; exit 1; }; exit 0
esac`;
  const all = { hirz: `${forever.length ? stays : ""}\nexec ${cli}`, ...programs };
  for (const [name, text] of Object.entries(all)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${text}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const whole = readFileSync(join(root, page), "utf8");
  const parts = whole.split(/^(?=## )/m);
  const is = (title: string) => (text: string) => text.startsWith(`## ${title}\n`);
  if (without && !parts.some(is(without))) throw new Error(`${page} has no part ${without}.`);
  const source =
    part === ""
      ? parts[0]
      : part
        ? parts.find(is(part))
        : without
          ? parts.filter((text) => !is(without)(text)).join("")
          : whole;
  if (!source) throw new Error(`${page} has no part ${part}.`);
  const lost = new Set(Object.keys(replace));
  const steps: string[] = [];
  const used: Block[] = [];
  for (const block of blocksOf(source)) {
    let { text } = block;
    for (const [from, to] of Object.entries(replace)) {
      if (text.includes(from)) lost.delete(from);
      text = text.replaceAll(from, to);
    }
    const file = /^(?:#|\/\/) ([\w./-]+)\n/.exec(text);
    if (file) {
      const to = join(folder, file[1]!);
      mkdirSync(dirname(to), { recursive: true });
      writeFileSync(to, text.slice(file[0].length));
    } else if (block.language === "sh") steps.push(text);
    else continue;
    used.push(block);
  }
  if (lost.size) throw new Error(`${page} has nothing to replace for ${[...lost].join(", ")}.`);
  if (!used.length) throw new Error(`${page} has nothing to run.`);

  const script = steps.map((step, i) => `printf "\\n@@ ${i}\\n"\n${step}`).join("\n");
  const child = Bun.spawn(["sh", "-euc", `exec 2>&1\n${script}`], {
    cwd: folder,
    env: { HOME: folder, HIRZ_NO_KEYCHAIN: "1", ...env, PATH: `${bin}:${process.env.PATH}` },
    stdin: "ignore",
    stdout: "pipe",
  });
  let said = "";
  for await (const piece of child.stdout.pipeThrough(new TextDecoderStream())) {
    said += piece;
    hear(said);
  }
  try {
    if ((await child.exited) !== 0) throw new Error(`${page} failed:\n${said.slice(-4000)}`);
    await look((command) => readFileSync(log(command), "utf8"));
  } finally {
    const stayed = join(folder, "stays");
    if (existsSync(stayed)) {
      for (const id of readFileSync(stayed, "utf8").trim().split("\n")) process.kill(Number(id));
      rmSync(stayed);
    }
  }
  ran(...used);
  /** What each step said. */
  return said
    .split(/\n@@ \d+\n/)
    .slice(1)
    .map((text, i) => ({ step: steps[i]!, said: text }));
}

/** What an agent does in these tests: it uses the service, and shows all that it can see. */
export const agentProgram = (url: string) => `echo "my-agent $*"; curl -sS ${url}/v1/orders; echo; env`;
