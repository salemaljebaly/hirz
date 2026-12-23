import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { androidNames, iosNames, isProfileName } from "@hirz/contracts";
import type { HeldFiles } from "../held-files";
import type { Loaded } from "../load";
import { exits, Stop, usage } from "../output";
import { type Link, linkName } from "../store";

const signs = (name: string) =>
  isProfileName(name) || [...Object.values(androidNames), ...Object.values(iosNames)].some((one) => one === name);
/** Whoever has an app can take it apart, so what signs it never goes into it. */
export function mayGoIn(name: string) {
  if (!/^[A-Za-z_]\w*$/.test(name)) throw usage(`${name} is not a name that Dart can ask for.`);
  if (signs(name)) throw usage(`${name} signs the app. It never goes into it.`);
  return name;
}

/** The names stand beside the link of the folder, so everybody who builds the app gets the same, and a review sees them. */
export function keepDefines(link: (Link & { folder: string }) | undefined, names: string[]) {
  if (!link) throw usage("Link this folder first, with `hirz link <project>`.");
  const file = join(link.folder, linkName);
  const { define: _, ...rest } = JSON.parse(readFileSync(file, "utf8")) as Link;
  const define = [...new Set(names.map(mayGoIn))].sort();
  writeFileSync(file, `${JSON.stringify({ ...rest, ...(define.length && { define }) }, null, 2)}\n`);
  return { file, define };
}

/** The file that `--dart-define-from-file` reads. `String.fromEnvironment("API_URL")` gets its values from there. */
export function definesIn({ values, files }: Pick<Loaded, "values" | "files">, names: string[], held: () => HeldFiles) {
  if (!names.length) return;
  for (const name of names.map(mayGoIn)) {
    if (files[name]) throw usage(`${name} is a file. Only texts go into the app.`);
    if (values[name] === undefined)
      throw new Stop(
        `The app wants ${name}, and it is not here.`,
        "secret_missing",
        exits.notFound,
        "Add it, or change the names with `hirz mobile define <names>`.",
      );
  }
  const defines = Object.fromEntries(names.map((name) => [name, values[name]]));
  return held().put("defines", "defines.json", JSON.stringify(defines));
}

/** The words after `flutter`, without its options. */
const wordsOf = (args: string[]) => {
  const at = args.findIndex((one) => basename(one) === "flutter");
  return at < 0 ? [] : args.slice(at + 1).filter((one) => !one.startsWith("-"));
};
export const isFlutterIpa = (args: string[]) => {
  const [first, second] = wordsOf(args);
  return first === "build" && second === "ipa" && !args.some((one) => /^--(export-|no-codesign)/.test(one));
};
/** These build the app, and take values for it. */
export const takesDefines = (args: string[]) => ["run", "build", "test", "drive"].includes(wordsOf(args)[0] ?? "");
