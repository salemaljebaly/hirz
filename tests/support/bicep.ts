import { createHash } from "node:crypto";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";

const version = "0.50.24";
const hash = "34ed5bae619f0f3ed2a131ea8b297a4a7236ca848ff31118a36732b52885a01f";
/** What the portal of Azure takes, made from the sources by the compiler of Microsoft. */
export async function bicep(file: string) {
  const binary = join(tmpdir(), `hirz-bicep-${version}`);
  if (!existsSync(binary)) {
    const url = `https://github.com/Azure/bicep/releases/download/v${version}/bicep-linux-x64`;
    const program = Buffer.from(await (await fetch(url)).arrayBuffer());
    if (createHash("sha256").update(program).digest("hex") !== hash) throw new Error("This is another Bicep.");
    writeFileSync(binary, program);
    chmodSync(binary, 0o755);
  }
  const env = { ...process.env, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: "1" };
  const done = await $`${binary} build ${file} --stdout`.env(env).quiet();
  return { template: `${JSON.stringify(JSON.parse(done.stdout.toString()), null, 2)}\n`, said: done.stderr.toString() };
}
