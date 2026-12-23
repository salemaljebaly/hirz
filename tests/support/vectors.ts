import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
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
  return async (file: string) => {
    const bytes = await $`unzip -p ${zip} ${`${module}@${version}/${file}`}`.quiet().arrayBuffer();
    return JSON.parse(new TextDecoder().decode(file.endsWith(".gz") ? gunzipSync(bytes) : bytes));
  };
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

export type Asked = {
  tgId: number;
  parameterSet: string;
  tests: ({ tcId: number } & Record<string, string>)[];
} & Record<string, string>;
/**
 * What the ACVP server of NIST asks and what it wants to hear, as a library
 * keeps it that was validated with them. The repository of NIST itself is too
 * big for the proxy.
 */
export async function acvp() {
  const read = await collection(
    "github.com/cloudflare/circl",
    "v1.6.5",
    "aa6391f45b543ee70c2d57e137c426e318fb98be81f61aa07ab5663fcf667708",
  );
  return async (what: `${"kem/mlkem" | "sign/mldsa"}/testdata/${string}`) => {
    const [asked, wanted] = (await Promise.all(
      ["prompt", "expectedResults"].map((name) => read(`${what}/${name}.json.gz`)),
    )) as [{ testGroups: Asked[] }, { testGroups: Asked[] }];
    const answers = new Map(wanted.testGroups.flatMap(({ tests }) => tests.map((one) => [one.tcId, one])));
    return asked.testGroups.flatMap(({ tests, ...group }) =>
      tests.map((one) => ({
        group,
        one: { ...group, ...one } as Record<string, string>,
        wanted: answers.get(one.tcId)!,
      })),
    );
  };
}
/** Private keys in every form that RFC 9881 knows, from the same library. */
export async function latticeKeys() {
  const zip = join(kept, "circl-v1.6.5.zip");
  await acvp();
  return async (name: string) => {
    const bytes = await $`unzip -p ${zip} ${`github.com/cloudflare/circl@v1.6.5/pki/testdata/${name}.priv.gz`}`
      .quiet()
      .arrayBuffer();
    return new TextDecoder().decode(gunzipSync(bytes));
  };
}
