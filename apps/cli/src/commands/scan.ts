import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { skippedFolders } from "@hirz/formats";
import { cover, type Found, logFormat, patchOptions, scanFile, scanPatch } from "@hirz/scan";
import { command } from "../command";
import { exits, type Output, Stop, usage } from "../output";

const allowedName = ".hirz-allow";
const largest = 5_000_000;
type Count = { files: number; commits: number };

const git = (folder: string, args: string[]) =>
  Bun.spawnSync(["git", "-C", folder, "-c", "core.quotePath=false", ...args], { stdout: "pipe", stderr: "pipe" });
function rootOf(folder: string): string | undefined {
  try {
    const it = git(folder, ["rev-parse", "--show-toplevel"]);
    return it.success ? it.stdout.toString().trim() : undefined;
  } catch {
    return undefined; // There is no git on this machine.
  }
}
const needRoot = (folder: string) => {
  const root = rootOf(folder);
  if (root) return root;
  throw new Stop(`${folder} is not in a git repository.`, "no_repository", exits.usage);
};

/** What git keeps or would keep. In a folder without git, every file outside the folders that programs fill. */
function filesOf(folder: string): string[] {
  const listed =
    rootOf(folder) === undefined
      ? undefined
      : git(folder, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  if (listed?.success) return [...new Set(listed.stdout.toString().split("\0"))].filter(Boolean);
  const found: string[] = [];
  const walk = (inside: string) => {
    for (const entry of readdirSync(inside, { withFileTypes: true })) {
      const path = join(inside, entry.name);
      if (entry.isDirectory() && !skippedFolders.test(entry.name)) walk(path);
      else if (entry.isFile()) found.push(relative(folder, path).replaceAll("\\", "/"));
    }
  };
  walk(folder);
  return found;
}
function* readFiles(folder: string, paths: string[], seen: Count, left: (path: string) => void): Generator<Found> {
  for (const path of paths) {
    const full = join(folder, path);
    const it = statSync(full, { throwIfNoEntry: false });
    if (!it?.isFile()) continue;
    if (it.size > largest) {
      left(path);
      continue;
    }
    const bytes = readFileSync(full);
    if (bytes.subarray(0, 8000).includes(0)) continue; // A picture or a program.
    seen.files++;
    yield* scanFile(bytes.toString("utf8"), { path });
  }
}
async function* readPatch(folder: string, args: string[], seen: Count): AsyncGenerator<Found> {
  const child = Bun.spawn(["git", "-C", folder, "-c", "core.quotePath=false", ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const said = new Response(child.stderr).text();
  yield* scanPatch(child.stdout, seen);
  // Half a history that ended early must not look clean.
  if ((await child.exited) !== 0)
    throw new Stop(`git could not read this: ${(await said).trim().split("\n")[0]}`, "git_failed", exits.failed);
}

const hookLine = "hirz scan --staged";
function install(folder: string, out: Output) {
  const root = needRoot(folder);
  const path = resolve(root, git(root, ["rev-parse", "--git-path", "hooks/pre-commit"]).stdout.toString().trim());
  const there = existsSync(path) ? readFileSync(path, "utf8") : undefined;
  if (there?.includes(hookLine)) return out.print({ hook: path, changed: false }, `${path} already does this.`);
  if (there !== undefined)
    throw new Stop(
      `${path} is there already, so it was left as it is.`,
      "hook_exists",
      exits.conflict,
      `Add this line to it: ${hookLine}`,
    );
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n# Stops a commit that holds a secret.\nexec ${hookLine}\n`);
  chmodSync(path, 0o755);
  out.print({ hook: path, changed: true }, `Every commit here is now checked first. The hook is ${path}.`);
}

/** One line each: the fingerprint, and after a `#` why it may stay. */
const allowedIn = (path: string) =>
  new Set(
    (existsSync(path) ? readFileSync(path, "utf8") : "")
      .split("\n")
      .map((line) => line.replace(/#.*/, "").trim())
      .filter(Boolean),
  );
const where = (one: Found) =>
  `${one.path}:${one.line}:${one.column}${one.commit ? ` in ${one.commit.slice(0, 10)}` : ""}`;

export const scan = command({
  name: "scan",
  about: "Find secrets that were written into files, changes or the history of git. It needs no sign-in",
  takes: "[<folder>]",
  options: {
    staged: { type: "boolean", about: "Only what the next commit would add" },
    history: { type: "boolean", about: "Everything that was ever committed, on every branch" },
    since: { type: "string", about: "Only commits after this one, such as origin/main" },
    install: { type: "boolean", about: "Check every commit of this repository before it is made" },
    accept: { type: "boolean", about: `Write what is found to ${allowedName}, so that only new ones are reported` },
  },
  examples: ["hirz scan", "hirz scan --install", "hirz scan --history --json", "hirz scan --since origin/main"],
  async run({ out }, [given = "."], { staged, history, since, install: hook, accept, reveal }) {
    const folder = resolve(given);
    if (!existsSync(folder)) throw new Stop(`There is no ${given}.`, "not_found", exits.notFound);
    if ([staged, history, since, hook].filter(Boolean).length > 1)
      throw usage("Use one of --staged, --history, --since and --install.");
    if (hook) return install(folder, out);
    const seen: Count = { files: 0, commits: 0 };
    const single = statSync(folder).isFile();
    const inGit = staged || history || since !== undefined;
    const root = inGit ? needRoot(folder) : single ? dirname(folder) : (rootOf(folder) ?? folder);
    if (
      since !== undefined &&
      (since.startsWith("-") || !git(root, ["rev-parse", "--verify", "--quiet", `${since}^{commit}`]).success)
    )
      throw usage(`git does not know ${since} here.`);
    const large: string[] = [];
    const inside = relative(root, folder).replaceAll("\\", "/");
    const found = staged
      ? readPatch(root, ["diff", "--cached", ...patchOptions], seen)
      : inGit
        ? readPatch(
            root,
            [
              "log",
              ...(history ? ["--all"] : [`${since}..HEAD`]),
              "--unified=1",
              "--diff-merges=first-parent",
              logFormat,
              ...patchOptions,
            ],
            seen,
          )
        : readFiles(
            root,
            single ? [inside] : filesOf(folder).map((path) => (inside ? `${inside}/${path}` : path)),
            seen,
            (path) => large.push(path),
          );
    const allowedAt = join(root, allowedName);
    const allowed = allowedIn(allowedAt);
    const all = new Map<string, Found>();
    let passed = 0;
    for await (const one of found) {
      if (allowed.has(one.fingerprint)) passed++;
      // The history begins with the newest commit. The oldest one is where the secret came in.
      else all.set(`${one.fingerprint}${history || since ? "" : `:${one.line}:${one.column}`}`, one);
    }
    const list = [...all.values()];
    if (large.length) out.note(`Too large to read: ${large.join(", ")}.`);
    if (accept && list.length) {
      const lines = [
        ...new Map(list.map((one) => [one.fingerprint, `${one.fingerprint}  # ${one.path}: ${one.title}`])).values(),
      ];
      const before = existsSync(allowedAt) ? `${readFileSync(allowedAt, "utf8").trimEnd()}\n` : "";
      writeFileSync(allowedAt, `${before}${lines.join("\n")}\n`);
    }
    const looked = seen.commits ? `${seen.commits} commits` : `${seen.files} files`;
    out.print(
      {
        findings: list.map(({ value, at: _, ...one }) => ({ ...one, shown: cover(value), ...(reveal && { value }) })),
        allowed: passed,
        read: seen,
      },
      () =>
        [
          ...list.flatMap((one) => [
            `${out.bold(where(one))}  ${one.title}${one.name ? ` ${one.name}` : ""}`,
            // Other people wrote this. A terminal must not read it as commands of its own.
            `  ${(reveal ? one.value : cover(one.value)).replace(/[^\P{Cc}\n]/gu, " ")}  ${out.dim(one.fingerprint)}`,
          ]),
          ...(list.length ? [""] : []),
          `${list.length ? `${list.length} found` : "No secrets found"} in ${looked}${passed ? `, and ${passed} allowed` : ""}.`,
          ...(list.length && accept
            ? [`Written to ${allowedName}. Look at each one before you commit that file.`]
            : []),
          ...(list.length && !accept
            ? [
                "Change each secret where it is used: somebody may have read it. If one is not a secret, write",
                `\`hirz:allow\` on its line, or its fingerprint in ${allowedName}.`,
              ]
            : []),
        ].join("\n"),
    );
    return list.length && !accept ? exits.failed : exits.ok;
  },
});
