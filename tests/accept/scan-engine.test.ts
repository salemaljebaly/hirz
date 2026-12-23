import { afterAll, expect, test } from "bun:test";
import { chmodSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { cover, type Found, fingerprint, scan, scanHunks } from "@hirz/scan";
import {
  files,
  keptScores,
  plantedFiles,
  precision,
  recall,
  type Scores,
  samples,
} from "../../packages/scan/bench/measure";
import { commandLine } from "../support/cli";
import { runGuide, samples as samplesOf } from "../support/guide";
import { repository } from "../support/repository";

const root = join(import.meta.dir, "../..");
const kept = "packages/scan/bench/results.json";

test("recall and precision on the public benchmark are not lower than they ever were", async () => {
  const [{ score: first }, { score: second }] = await Promise.all([samples(), files()]);
  expect({ samples: first, files: second }).toEqual(await keptScores());
  // Whoever writes lower numbers into the file does not get past this either.
  const git = (...args: string[]) => Bun.spawnSync(["git", "-C", root, ...args]).stdout.toString();
  for (const commit of git("log", "--format=%H", "--", kept).split("\n").filter(Boolean)) {
    const before = JSON.parse(git("show", `${commit}:${kept}`)) as Scores;
    for (const [name, now] of [
      ["samples", first],
      ["files", second],
    ] as const) {
      expect(recall(now)).toBeGreaterThanOrEqual(recall(before[name]));
      expect(precision(now)).toBeGreaterThanOrEqual(precision(before[name]));
    }
  }
  expect(first.planted).toBeGreaterThan(5000);
});
test("the numbers in the documentation are the measured ones", async () => {
  const scores = await keptScores();
  const page = readFileSync(join(root, "docs/scanning.md"), "utf8").replace(/ +/g, " ");
  for (const score of Object.values(scores)) {
    const row = [score.planted, recall(score), precision(score)].map((one) =>
      one > 1 ? one.toLocaleString("en") : `${(one * 100).toFixed(1)}%`,
    );
    expect(page).toContain(row.join(" | "));
  }
});

const repo = repository();
const cli = commandLine("http://127.0.0.1:9");
afterAll(() => repo.remove());
type Answer = {
  findings: (Omit<Found, "value" | "at"> & { shown: string; value?: string })[];
  allowed: number;
  read: { files: number; commits: number };
};
const look = async (...args: string[]) => {
  const { out, code, problems } = await cli.run(["scan", repo.folder, ...args, "--json"]);
  if (!out) throw new Error(problems);
  return { ...(JSON.parse(out) as Answer), code, out };
};

test("the command finds every planted secret of a folder, at its line, and never prints one", async () => {
  const planted = await plantedFiles("command");
  for (const { path, text } of planted) repo.write(path, text);
  const { findings, code, out } = await look();
  expect(code).toBe(1);
  const expected = planted.flatMap(({ path, text, secrets }) =>
    secrets.map(({ at }) => `${path}:${text.slice(0, at).split("\n").length}`),
  );
  expect(findings.map((one) => `${one.path}:${one.line}`).sort()).toEqual(expected.sort());
  for (const { secrets } of planted) for (const { value } of secrets) expect(out).not.toContain(value);
  const shown = await cli.run(["scan", repo.folder]);
  for (const { secrets } of planted) for (const { value } of secrets) expect(shown.out).not.toContain(value);
  // Only when somebody asks for it.
  const token = planted.find(({ path }) => path === ".npmrc")!.secrets[0]!.value;
  expect((await look("--reveal")).out).toContain(token);
});
test("what git leaves out is not read, and neither are pictures", async () => {
  repo.write(".gitignore", "private/\n");
  repo.write("private/.env", "API_TOKEN=Zf3D0LXCM3EIMbgJpUNnkRtOfOueHznB\n");
  repo.write("logo.bin", "\0\0API_TOKEN=Zf3D0LXCM3EIMbgJpUNnkRtOfOueHznB\n");
  const { findings } = await look();
  expect(findings.filter(({ path }) => /private|logo/.test(path))).toEqual([]);
});
test("the history shows who brought a secret in, also when it is long gone and on another branch", async () => {
  const fresh = repository();
  const token = "Zf3D0LXCM3EIMbgJpUNnkRtOfOueHznB";
  fresh.write("readme.md", "# Shop\n");
  fresh.commit("start");
  fresh.git("checkout", "-q", "-b", "try");
  fresh.write("config/app.yaml", `name: shop\napi_token: ${token}\n`);
  const guilty = fresh.commit("try a token", "Sam");
  fresh.write("config/app.yaml", `# moved\nname: shop\napi_token: ${token}\n`);
  fresh.commit("move it", "Kim");
  fresh.write("config/app.yaml", "name: shop\n");
  fresh.commit("take it out", "Kim");
  fresh.git("checkout", "-q", "main");
  try {
    expect((await cli.run(["scan", fresh.folder])).code).toBe(0);
    const { out, code } = await cli.run(["scan", fresh.folder, "--history", "--json"]);
    expect(code).toBe(1);
    const { findings, read } = JSON.parse(out) as Answer;
    expect(findings).toEqual([
      expect.objectContaining({ path: "config/app.yaml", line: 2, commit: guilty, author: "Sam", name: "api_token" }),
    ]);
    expect(read.commits).toBe(4);
    // A pull request is asked only about its own commits.
    fresh.git("checkout", "-q", "try");
    expect((await cli.run(["scan", fresh.folder, "--since", "main"])).code).toBe(1);
    expect((await cli.run(["scan", fresh.folder, "--since", "HEAD~1"])).code).toBe(0);
    for (const wrong of ["nowhere", "--output=x"]) {
      const answer = await cli.run(["scan", fresh.folder, `--since=${wrong}`]);
      expect(answer.code).toBe(2);
    }
  } finally {
    fresh.remove();
  }
});
test("what was looked at and accepted is quiet until another secret takes its place", async () => {
  const fresh = repository();
  fresh.write("app.py", 'token = "Zf3D0LXCM3EIMbgJpUNnkRtOfOueHznB"\n');
  const ask = (...args: string[]) => cli.run(["scan", fresh.folder, ...args]);
  try {
    expect((await ask()).code).toBe(1);
    expect((await ask("--accept")).code).toBe(0);
    const file = readFileSync(join(fresh.folder, ".hirz-allow"), "utf8");
    expect(file).toMatch(/^[0-9a-f]{16} {2}# app\.py: /);
    expect(file).not.toContain("Zf3D0");
    fresh.write("app.py", '# moved down\n\ntoken = "Zf3D0LXCM3EIMbgJpUNnkRtOfOueHznB"\n');
    expect(await ask()).toMatchObject({ code: 0, out: expect.stringContaining("1 allowed") });
    fresh.write("app.py", 'token = "9cK2vYt7Wq0ZpLr5sXb8Nh3Jd6Gf1MaQ"\n');
    expect((await ask()).code).toBe(1);
    fresh.write("app.py", 'token = "9cK2vYt7Wq0ZpLr5sXb8Nh3Jd6Gf1MaQ"  # hirz:allow\n');
    expect((await ask()).code).toBe(0);
  } finally {
    fresh.remove();
  }
});
test("every command of the page runs, and its example is allowed as it says", async () => {
  const [example] = samplesOf("docs/scanning.md", "python");
  expect(scan(example!.replace(/ {2}#.*/, ""), "app.py").length).toBe(1);
  expect(scan(example!, "app.py")).toEqual([]);
  const fresh = repository();
  try {
    fresh.write("app.txt", "one\n");
    fresh.commit("start");
    fresh.git("update-ref", "refs/remotes/origin/main", "HEAD");
    fresh.write("app.txt", "two\n");
    fresh.commit("work");
    const steps = await runGuide("docs/scanning.md", { folder: fresh.folder, env: fresh.env });
    expect(steps[0]!.said).toContain("No secrets found");
  } finally {
    fresh.remove();
  }
}, 30_000);
test("a history that git cannot read does not look clean", async () => {
  const fresh = repository();
  try {
    fresh.write("a.txt", "a\n".repeat(50));
    const commit = fresh.commit("start");
    const blob = fresh.git("rev-parse", `${commit}:a.txt`);
    const file = join(fresh.folder, ".git/objects", blob.slice(0, 2), blob.slice(2));
    chmodSync(file, 0o644);
    rmSync(file);
    const answer = await cli.run(["scan", fresh.folder, "--history"]);
    expect(answer.code).toBe(1);
    expect(answer.problems).toContain("git could not read this");
    expect(answer.out).toBe("");
    const nowhere = await cli.run(["scan", cli.folder, "--history"]);
    expect(nowhere.code).toBe(2);
  } finally {
    fresh.remove();
  }
});
test("nothing that a file holds can hang the scanner or speak to the terminal", async () => {
  const long = 200_000;
  const hard = {
    letters: "a".repeat(long),
    names: "token".repeat(long / 5),
    quotes: `password = "${"\\".repeat(long)}`,
    dashes: `-----BEGIN PRIVATE ${"KEY"}-----\n`.repeat(5000),
    addresses: "a://b:c".repeat(long / 7),
    curl: `curl ${"-u a: ".repeat(long / 6)}`,
    data: `kind: Secret\napiVersion: v1\ndata:\n${"  a: b\n".repeat(long / 7)}`,
    spaces: `token${" ".repeat(long)}=x`,
    webTokens: "eyJ".repeat(long / 3),
    equals: "key=".repeat(long / 4),
  };
  const slow: string[] = [];
  for (const [name, text] of Object.entries(hard)) {
    const from = performance.now();
    scan(text, "a.yaml");
    const took = performance.now() - from;
    if (took > 1000) slow.push(`${name} took ${took.toFixed(0)} ms`);
  }
  expect(slow).toEqual([]);
  repo.write("evil.env", "MY_\u001b[2JTOKEN=Zf3D0LXCM3EIMbgJpUNnkRtOfOueHznB\n");
  expect((await cli.run(["scan", repo.folder, "--reveal"])).out).not.toContain("\u001b");
}, 60_000);
test("a key of many lines is found when only it was added, at the line where it begins", () => {
  const key = Bun.spawnSync(["openssl", "genpkey", "-algorithm", "ed25519"]).stdout.toString().trim().split("\n");
  const long = Bun.spawnSync(["openssl", "genrsa", "2048"]).stdout.toString().trim().split("\n");
  expect(key.length).toBe(3);
  const hunk = `@@ -10,2 +10,${long.length + 2} @@ x\n before\n${long.map((line) => `+${line}`).join("\n")}\n after\n`;
  expect(scanHunks(hunk, { path: "k.pem" })).toMatchObject([{ rule: "private-key", line: 11 }]);
  // The lines around a change are there already, so they are not reported again.
  const old = "@@ -1,2 +1,3 @@\n token: Zf3D0LXCM3EIMbgJpUNnkRtOfOueHznB\n+name: shop\n end: 1\n";
  expect(scanHunks(old, { path: "a.yaml" })).toEqual([]);
});
test("what is shown of a secret is too little to use it", () => {
  for (const { secrets } of [{ secrets: ["hunter2!", "Winter-Boot-77", "ghp_ggcje856atkckkl53j2ipl0ieemxk8usby3m"] }])
    for (const value of secrets) {
      const shown = cover(value).replace("…", "");
      expect(value.length - shown.replace(/^[a-z]+_/, "").length).toBeGreaterThanOrEqual(8);
    }
  const one = { rule: "token", title: "", line: 1, column: 8, at: 7, value: "abc123" };
  const same = (value: string) => fingerprint("a", { ...one, value }, `token: ${value}`, 7);
  // 256 passwords or fewer share a fingerprint with any other: it proves nothing about which one it was.
  expect(new Set(Array.from({ length: 5000 }, (_, i) => same(`pw-${i}`))).size).toBeLessThanOrEqual(256);
});
