/** Lists the samples of the documentation that no test has run since they were written. Run the tests first. */
import { readFileSync } from "node:fs";
import { blocksOf, hasRun } from "../tests/support/guide";

const root = `${import.meta.dir}/..`;
const places = ["README.md", "docs/**/*.md", "sdks/*/README.md", "packages/*/README.md"];
const pages = places.flatMap((place) => [...new Bun.Glob(place).scanSync(root)].sort());
let samples = 0;
const left: string[] = [];
for (const page of pages)
  for (const block of blocksOf(readFileSync(`${root}/${page}`, "utf8"))) {
    if (block.language === "text") continue;
    samples++;
    if (!hasRun(block)) left.push(`${page}: ${block.text.trim().split("\n")[0]}`);
  }
console.log(`${samples - left.length} of ${samples} samples have run.`);
if (left.length) {
  console.error(left.join("\n"));
  process.exit(1);
}
