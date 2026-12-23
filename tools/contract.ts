/** Writes the files that are made from the schemas, or with `--check` fails when one is not up to date. */
import { version } from "@hirz/config";
import { contract, toOpenApi } from "@hirz/contracts";
import { stringify } from "yaml";
import { definitions } from "../apps/operator/src/schema";

const root = `${import.meta.dir}/..`;
/** GitHub runs the file that lies in the repository, so it is built here and committed. */
async function action() {
  const { outputs } = await Bun.build({
    entrypoints: [`${root}/ci/github/src/index.ts`],
    target: "node",
    format: "esm",
    minify: { syntax: true, whitespace: true },
  });
  return outputs[0]!.text();
}
const files: Record<string, string> = {
  "packages/contracts/openapi.json": `${JSON.stringify(toOpenApi(contract, version), null, 2)}\n`,
  "ci/github/dist/index.js": await action(),
  ...Object.fromEntries(
    definitions().map((one) => [
      `deploy/kubernetes/operator/crds/${one.spec.names.plural}.yaml`,
      stringify(one, { lineWidth: 0, aliasDuplicateObjects: false }),
    ]),
  ),
};
for (const [path, text] of Object.entries(files)) {
  const file = Bun.file(`${root}/${path}`);
  if (!process.argv.includes("--check")) await Bun.write(file, text);
  else if (!(await file.exists()) || (await file.text()) !== text) {
    console.error(`${path} is not up to date. Run \`bun run contract\` and commit the file.`);
    process.exit(1);
  }
}
