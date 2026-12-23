/** Writes the files that are made from the schemas, or with `--check` fails when one is not up to date. */
import { version } from "@hirz/config";
import { contract, toOpenApi } from "@hirz/contracts";
import { stringify } from "yaml";
import { everywhere, type Options } from "../apps/cli/src/command";
import { commands } from "../apps/cli/src/main";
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
/** The second half of the page about the command line. The first half is written by hand. */
async function commandLine() {
  const page = "docs/command-line.md";
  const heading = "## Every command\n";
  const [before] = (await Bun.file(`${root}/${page}`).text()).split(heading);
  const table = (options: Options) => {
    const rows = Object.entries(options).map(([name, { short, type, about }]) => [
      `\`--${name}${type === "string" ? " <…>" : ""}\`${short ? `, \`-${short}\`` : ""}`,
      about.replaceAll("|", "\\|"),
    ]);
    const width = [0, 1].map((i) => Math.max(...rows.map((row) => row[i]!.length)));
    return [["Option", "What it does"], width.map((w) => "-".repeat(w)), ...rows]
      .map((row) => `| ${row.map((cell, i) => cell.padEnd(width[i]!)).join(" | ")} |`)
      .join("\n");
  };
  const parts = commands.map(({ name, takes, about, options, examples }) =>
    [
      `### hirz ${name}`,
      `${about}.`,
      `\`hirz ${name}${takes ? ` ${takes}` : ""}\``,
      options && table(options),
      examples && `For example ${examples.map((one) => `\`${one}\``).join(", ")}.`,
    ]
      .filter(Boolean)
      .join("\n\n"),
  );
  return `${[`${before}${heading}`.trimEnd(), "These work with all of them:", table(everywhere), ...parts].join("\n\n")}\n`;
}
const files: Record<string, string> = {
  "packages/contracts/openapi.json": `${JSON.stringify(toOpenApi(contract, version), null, 2)}\n`,
  "docs/command-line.md": await commandLine(),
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
