/** Lists the samples of the documentation that no test has run since they were written. Run the tests first. */
import { readFileSync } from "node:fs";
import { blocksOf, hasRun } from "../tests/support/guide";

const root = `${import.meta.dir}/..`;
const places = ["README.md", "docs/**/*.md", "sdks/*/README.md", "packages/*/README.md"];
const pages = places.flatMap((place) => [...new Bun.Glob(place).scanSync(root)].sort());
let samples = 0;
const left: string[] = [];
const untried: string[] = [];
for (const page of pages)
  for (const block of blocksOf(readFileSync(`${root}/${page}`, "utf8"))) {
    if (block.language === "text") continue;
    samples++;
    // Nothing here is Windows. The page has to say that nobody has tried it.
    if (block.language === "powershell") untried.push(page);
    else if (!hasRun(block)) left.push(`${page}: ${block.text.trim().split("\n")[0]}`);
  }
console.log(`${samples - left.length - untried.length} of ${samples} samples have run.`);
if (untried.length) console.log(`Only for Windows, and not tried: ${untried.join(", ")}.`);
if (left.length) {
  console.error(left.join("\n"));
  process.exit(1);
}
