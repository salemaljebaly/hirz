/**
 * Measures the scanner on planted secrets, and says when it got worse.
 * `bun run scan:measure` prints the numbers. With `--write` it also keeps
 * them, and the next run and the test compare with what was kept.
 */
import { createHash, generateKeyPairSync } from "node:crypto";
import { scan } from "../src/index";

const here = (name: string) => `${import.meta.dir}/${name}`;
export type Score = { planted: number; found: number; clean: number; flagged: number };
export type Scores = { samples: Score; files: Score };
/** How much of what is planted is found, and how much of what is found was planted. */
export const recall = ({ planted, found }: Score) => found / planted;
export const precision = ({ found, flagged }: Score) => found / (found + flagged);

/**
 * The samples that two public projects test their scanners with, one text
 * each. `bench/README.md` says where they come from and what was left out.
 */
export async function samples() {
  const packed = await Bun.file(here("samples.jsonl.gz")).bytes();
  const score: Score = { planted: 0, found: 0, clean: 0, flagged: 0 };
  const wrong: string[] = [];
  for (const line of new TextDecoder().decode(Bun.gunzipSync(packed)).split("\n")) {
    const [, secret, path, text] = JSON.parse(line) as [string, 0 | 1, string, string];
    const found = scan(text, path);
    score[secret ? "planted" : "clean"]++;
    if (found.length) score[secret ? "found" : "flagged"]++;
    if (!!found.length !== !!secret)
      wrong.push(`${secret ? "missed " : "flagged"} ${JSON.stringify(text).slice(0, 150)}`);
  }
  return { score, wrong };
}

const letters = {
  A: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
  h: "0123456789abcdef",
  l: "abcdefghijklmnopqrstuvwxyz0123456789",
  U: "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567",
  b: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/",
  d: "0123456789",
};
/** The same bytes for the same seed, on every machine. */
function* bytes(seed: string): Generator<number> {
  for (let i = 0; ; i++) yield* createHash("sha256").update(`${seed}:${i}`).digest();
}
/** Fills in the values. It gives the text of each file and where its secrets stand. */
export async function plantedFiles(seed = "hirz") {
  const source = bytes(seed);
  const next = (from: string) => {
    for (;;) {
      const byte = source.next().value as number;
      if (byte < 256 - (256 % from.length)) return from[byte % from.length]!;
    }
  };
  const some = (kind: string, count: number) =>
    Array.from({ length: count }, () => next(letters[kind as keyof typeof letters])).join("");
  const pem = () =>
    generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    }).privateKey.replaceAll("\n", "\\n");
  const template = await Bun.file(here("planted.txt")).text();
  return template
    .split(/^=== /m)
    .slice(1)
    .map((part) => {
      const end = part.indexOf("\n");
      const filled = part
        .slice(end + 1)
        .replace("⟦PEM⟧", () => `⟦${pem()}⟧`)
        .replace(/\{u\}/g, () => [8, 4, 4, 4, 12].map((count) => some("h", count)).join("-"))
        .replace(/\{([AhlUbd])(\d+)\}/g, (_, kind: string, count: string) => some(kind, Number(count)));
      const secrets: { at: number; value: string }[] = [];
      let text = "";
      for (const piece of filled.split(/(⟦[^⟧]*⟧)/)) {
        const value = piece.startsWith("⟦") ? piece.slice(1, -1) : undefined;
        if (value !== undefined) secrets.push({ at: text.length, value });
        text += value ?? piece;
      }
      return { path: part.slice(0, end), text, secrets };
    });
}
/** Here the right place counts: a finding beside the secret is a miss and a false alarm. */
export async function files(seeds = 20) {
  const score: Score = { planted: 0, found: 0, clean: 0, flagged: 0 };
  const wrong = new Set<string>();
  for (let seed = 0; seed < seeds; seed++)
    for (const { path, text, secrets } of await plantedFiles(`hirz-${seed}`)) {
      const found = scan(text, path);
      const hits = (at: number, end: number) => (one: { at: number; value: string }) =>
        one.at < end && at < one.at + one.value.length;
      score.planted += secrets.length;
      score.clean += text.split("\n").length - secrets.length;
      for (const one of secrets)
        if (found.some(hits(one.at, one.at + one.value.length))) score.found++;
        else wrong.add(`missed  ${path}: ${one.value.slice(0, 60)}`);
      for (const one of found)
        if (!secrets.some(hits(one.at, one.at + one.value.length))) {
          score.flagged++;
          wrong.add(`flagged ${path}:${one.line} ${one.rule} ${one.name ?? ""} ${one.value.slice(0, 60)}`);
        }
    }
  return { score, wrong: [...wrong] };
}

const kept = here("results.json");
export const keptScores = async () => (await Bun.file(kept).json()) as Scores;
const percent = (part: number) => `${(part * 100).toFixed(1)}%`;

if (import.meta.main) {
  const [first, second] = await Promise.all([samples(), files()]);
  for (const [name, { score, wrong }] of Object.entries({ samples: first, files: second })) {
    console.log(
      `${name}: recall ${percent(recall(score))} (${score.found} of ${score.planted}), precision ${percent(precision(score))}, ${score.flagged} false alarms on ${score.clean} clean`,
    );
    if (process.argv.includes("--wrong")) console.log(wrong.map((line) => `  ${line}`).join("\n"));
  }
  if (process.argv.includes("--write"))
    await Bun.write(kept, `${JSON.stringify({ samples: first.score, files: second.score }, null, 2)}\n`);
}
