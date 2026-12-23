import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";

const kept = join(homedir(), ".cache/hirz-tools");
/** A public collection of test vectors, as the proxy for Go modules hands it out: always the same bytes for a version. */
async function collection(module: string, version: string, sum: string) {
  const zip = join(kept, `${module.split("/").at(-1)}-${version}.zip`);
  if (!existsSync(zip)) {
    mkdirSync(kept, { recursive: true });
    const path = module.replace(/[A-Z]/g, (letter) => `!${letter.toLowerCase()}`);
    const answer = await fetch(`https://proxy.golang.org/${path}/@v/${version}.zip`);
    if (!answer.ok) throw new Error(`${module} cannot be loaded: ${answer.status}`);
    const next = `${zip}.${process.pid}`;
    writeFileSync(next, await answer.bytes());
    renameSync(next, zip);
  }
  const found = new Bun.CryptoHasher("sha256").update(await Bun.file(zip).bytes()).digest("hex");
  if (found !== sum) throw new Error(`${zip} is not the file that was looked at: ${found}`);
  return async (file: string) => JSON.parse(await $`unzip -p ${zip} ${`${module}@${version}/${file}`}`.quiet().text());
}

export type Vector = {
  tcId: number;
  comment: string;
  flags: string[];
  result: "valid" | "invalid" | "acceptable";
} & Record<string, string>;
export type Group = Record<string, string & Record<string, string>> & { tests: Vector[] };
/** https://github.com/C2SP/wycheproof: what went wrong in other libraries before, as cases to try. */
export async function wycheproof() {
  const read = await collection(
    "github.com/C2SP/wycheproof",
    "v0.0.0-20261214140904-cb2308fa39a7",
    "2f5a4118072469fb378d707bca0712ea154d3b4ad7bb647a08731d0b21af82c1",
  );
  return async (name: string) =>
    (await read(`testvectors_v1/${name}_test.json`)) as { numberOfTests: number; testGroups: Group[] };
}
export const hex = (text: string) => Buffer.from(text, "hex");
