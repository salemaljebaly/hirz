/** Every installed package needs a licence from the allow list of `AGENTS.md`. */
import { $, Glob } from "bun";

const allowed = new Set([
  "MIT",
  "MIT-0",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "MPL-2.0",
  "0BSD",
  "Unlicense",
  "CC0-1.0",
  "BlueOak-1.0.0",
  "Python-2.0",
  "OFL-1.1",
  "CC-BY-4.0",
  "WTFPL",
  "Zlib",
  "Unicode-3.0",
]);
/** Packages that name their licence in a file only. Somebody read each of these files. */
const read: Record<string, string> = {};
/**
 * Ready-made binaries that the image library of Next.js loads next to it. They
 * are LGPL, stay separate files, and are not part of what we write or publish.
 */
const loadedApart = /^@img\/sharp-/;

/** Cuts at a word that stands outside of all brackets. Older packages in Rust write a slash for "or". */
function cut(text: string, word: "AND" | "OR"): string[] {
  const parts = [""];
  let depth = 0;
  for (const piece of text.replaceAll("/", " OR ").split(/([()]|\s+(?:AND|OR)\s+)/i)) {
    if (piece === "(") depth++;
    if (piece === ")") depth--;
    if (depth === 0 && piece.trim().toUpperCase() === word) parts.push("");
    else parts[parts.length - 1] += piece;
  }
  return parts;
}

export function allows(expression: string): boolean {
  const text = expression.trim().replace(/^MIT License$/, "MIT");
  const [either, all] = [cut(text, "OR"), cut(text, "AND")];
  if (either.length > 1) return either.some(allows);
  if (all.length > 1) return all.every(allows);
  const inner = /^\((.*)\)$/s.exec(text)?.[1];
  return inner ? allows(inner) : allowed.has(text);
}

if (import.meta.main) {
  const root = `${import.meta.dir}/..`;
  const bad = new Map<string, string>();
  let count = 0;
  const files = ["*", "@*/*"].map((name) => new Glob(`node_modules/.bun/*/node_modules/${name}/package.json`));
  for (const file of files.flatMap((glob) => [...glob.scanSync({ cwd: root, dot: true })])) {
    const { name, version, license, licenses } = await Bun.file(`${root}/${file}`).json();
    if (!name || !version || loadedApart.test(name)) continue;
    count++;
    const found =
      typeof license === "string"
        ? license
        : (license?.type ?? licenses?.map((l: { type: string }) => l.type).join(" OR ") ?? read[name] ?? "none");
    if (!allows(found)) bad.set(`${name}@${version}`, found);
  }
  if (Bun.which("cargo")) {
    const { packages } = await $`cargo metadata --format-version 1 --locked`.cwd(`${root}/native`).quiet().json();
    for (const { name, version, license } of packages as { name: string; version: string; license?: string }[]) {
      count++;
      if (!allows(license ?? "none")) bad.set(`${name}@${version}`, license ?? "none");
    }
  } else console.info("Without Rust, the packages of `native` were not looked at. The checks on GitHub do.");
  if (!count) bad.set("node_modules", "nothing is installed, so nothing was checked");
  for (const [name, licence] of bad) console.error(`${name}: ${licence}`);
  if (bad.size) process.exit(1);
  console.log(`${count} packages, all with an allowed licence.`);
}
