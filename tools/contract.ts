/** Writes the OpenAPI file, or with `--check` fails when it is not up to date. */
import { contract, toOpenApi } from "@hirz/contracts";

const path = `${import.meta.dir}/../packages/contracts/openapi.json`;
const text = `${JSON.stringify(toOpenApi(contract, "0.0.0"), null, 2)}\n`;
if (process.argv.includes("--check")) {
  const file = Bun.file(path);
  if (!(await file.exists()) || (await file.text()) !== text) {
    console.error("The contract changed. Run `bun run contract` and commit the file.");
    process.exit(1);
  }
} else await Bun.write(path, text);
