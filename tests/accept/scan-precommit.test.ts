import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commandFile, commandLine } from "../support/cli";
import { type Repository, repository } from "../support/repository";
import { scratch } from "../support/scratch";

const token = "Zf3D0LXCM3EIMbgJpUNnkRtOfOueHznB";
const cli = commandLine("http://127.0.0.1:9");
let large: Repository;
let program: string;
beforeAll(async () => {
  // What people install is one compiled program, so that is what is measured.
  program = join(scratch("hirz-program"), "hirz");
  const built = Bun.spawnSync(
    [
      process.execPath,
      "build",
      "--compile",
      "--minify",
      "--external",
      "cpu-features",
      "--external",
      "*.node",
      "--outfile",
      program,
      commandFile,
    ],
    { cwd: join(import.meta.dir, "../..") },
  );
  if (!built.success) throw new Error(built.stderr.toString());
  large = repository();
  const code = readFileSync(join(import.meta.dir, "../../packages/contracts/src/projects.ts"), "utf8").slice(0, 3000);
  for (let i = 0; i < 10_000; i++) large.write(`src/part-${i % 100}/file-${i}.ts`, `// ${i}\n${code}`);
  large.commit("ten thousand files");
}, 120_000);
afterAll(() => large?.remove());

const staged = (folder: string) => {
  const from = performance.now();
  const { exitCode, stdout } = Bun.spawnSync([program, "scan", folder, "--staged", "--json"], { env: cli.env });
  return { took: performance.now() - from, exitCode, answer: JSON.parse(stdout.toString()) };
};
/** The best of a few, because other tests run on this machine at the same time. */
const best = (folder: string) =>
  Array.from({ length: 5 }, () => staged(folder)).reduce((one, other) => (other.took < one.took ? other : one));

test("the staged changes of a repository with 10,000 files are read in under a second", () => {
  expect(large.git("ls-files").split("\n").length).toBe(10_000);
  for (let i = 0; i < 500; i++)
    large.write(`src/part-${i % 100}/file-${i}.ts`, `// changed ${i}\nexport const a = ${i};\n`);
  large.write("src/part-7/file-7.ts", `export const apiToken = "${token}";\n`);
  large.git("add", "-A");
  const { took, exitCode, answer } = best(large.folder);
  expect(exitCode).toBe(1);
  expect(answer.read.files).toBe(500);
  expect(answer.findings).toMatchObject([{ path: "src/part-7/file-7.ts", line: 1, name: "apiToken" }]);
  console.log(`500 changed files of 10,000: ${took.toFixed(0)} ms`);
  expect(took).toBeLessThan(1000);
}, 60_000);
test("even a first commit of 10,000 files is read in under two seconds", () => {
  const first = repository();
  try {
    large.git("worktree", "list");
    Bun.spawnSync(["cp", "-r", `${large.folder}/src`, first.folder]);
    first.git("add", "-A");
    const { took, answer } = best(first.folder);
    expect(answer.read.files).toBe(10_000);
    console.log(`10,000 new files: ${took.toFixed(0)} ms`);
    expect(took).toBeLessThan(2000);
  } finally {
    first.remove();
  }
}, 60_000);

test("the hook stops a commit with a secret and lets every other one pass", async () => {
  const repo = repository();
  try {
    const path = `${join(program, "..")}:${repo.env.PATH}`;
    const commit = () =>
      Bun.spawnSync(["git", "-C", repo.folder, "commit", "-q", "-m", "work"], {
        env: { ...repo.env, PATH: path, GIT_AUTHOR_NAME: "Someone", HIRZ_NO_KEYCHAIN: "1" },
      });
    repo.write("a.txt", "one\n");
    expect((await cli.run(["scan", repo.folder, "--install"])).code).toBe(0);
    repo.git("add", "-A");
    expect(commit().exitCode).toBe(0);
    repo.write("a.txt", `one\napi_token = "${token}"\n`);
    // Not staged yet, so it is not part of the next commit.
    expect((await cli.run(["scan", repo.folder, "--staged"])).code).toBe(0);
    repo.git("add", "-A");
    const stopped = commit();
    expect(stopped.exitCode).toBe(1);
    const said = stopped.stdout.toString() + stopped.stderr.toString();
    expect(said).toContain("a.txt:2:14");
    expect(said).not.toContain(token);
    expect(repo.git("log", "--oneline").split("\n").length).toBe(1);
    // What counts is what is staged, not what the file holds by now.
    repo.write("a.txt", "one\ntwo\n");
    expect(commit().exitCode).toBe(1);
    repo.git("add", "-A");
    expect(commit().exitCode).toBe(0);
    // A secret that goes out is no reason to stop.
    repo.write("a.txt", "one\n");
    repo.git("add", "-A");
    expect(commit().exitCode).toBe(0);
  } finally {
    repo.remove();
  }
}, 60_000);
test("a hook that somebody wrote is left alone, and the shared folder for hooks is used", async () => {
  const repo = repository();
  try {
    const hook = join(repo.folder, ".git/hooks/pre-commit");
    repo.write(".git/hooks/pre-commit", "#!/bin/sh\nmake lint\n");
    const answer = await cli.run(["scan", repo.folder, "--install"]);
    expect(answer.code).toBe(6);
    expect(answer.problems).toContain("hirz scan --staged");
    expect(readFileSync(hook, "utf8")).toBe("#!/bin/sh\nmake lint\n");
    writeFileSync(hook, "#!/bin/sh\nmake lint\nhirz scan --staged\n");
    chmodSync(hook, 0o755);
    expect((await cli.run(["scan", repo.folder, "--install"])).code).toBe(0);
    repo.git("config", "core.hooksPath", ".githooks");
    expect((await cli.run(["scan", repo.folder, "--install"])).code).toBe(0);
    expect(existsSync(join(repo.folder, ".githooks/pre-commit"))).toBe(true);
  } finally {
    repo.remove();
  }
});
test("files with odd names and settings of the person do not hide a secret", async () => {
  const repo = repository();
  try {
    for (const [name, value] of [
      ["diff.noprefix", "true"],
      ["diff.mnemonicPrefix", "true"],
      ["color.ui", "always"],
      ["diff.external", "/bin/true"],
      ["diff.renames", "copies"],
    ] as const)
      repo.git("config", name, value);
    for (const path of ["with space.env", "عربي/سر.env", 'quote".env', "-dash.env", "tab\tin.env"])
      repo.write(path, `API_TOKEN=${token}\n`);
    repo.git("add", "-A");
    const { out } = await cli.run(["scan", repo.folder, "--staged", "--json"]);
    const paths = JSON.parse(out)
      .findings.map((one: { path: string }) => one.path)
      .sort();
    expect(paths).toEqual(["-dash.env", 'quote".env', "tab\tin.env", "with space.env", "عربي/سر.env"].sort());
  } finally {
    repo.remove();
  }
});
