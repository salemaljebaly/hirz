import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { androidNames } from "@hirz/contracts";
import { replaceFile } from "../files";
import { usage } from "../output";

export const signingFile = "hirz-signing.gradle";
const names = androidNames;
const script = `// Made by \`hirz mobile setup\`. Keep it in Git: it holds no secret.
// \`hirz mobile run -- flutter build appbundle\` brings the keystore and its passwords.
// Without them nothing changes, so a debug build needs no key.
def keystore = System.getenv("${names.keystore}")
if (keystore) {
    android {
        signingConfigs {
            hirz {
                storeFile = file(keystore)
                storePassword = System.getenv("${names.password}")
                keyAlias = System.getenv("${names.alias}")
                keyPassword = System.getenv("${names.keyPassword}")
            }
        }
        buildTypes {
            release {
                signingConfig = signingConfigs.hirz
            }
        }
    }
}
`;

/** The module that makes the app. It is here, in `app`, or in `android/app` for Flutter and React Native. */
export function appModule(from: string) {
  for (const place of ["android/app", "app", "."])
    for (const name of ["build.gradle.kts", "build.gradle"]) {
      const file = join(from, place, name);
      if (
        existsSync(file) &&
        /com\.android\.application|dev\.flutter\.flutter-gradle-plugin|libs\.plugins\.android\.application/.test(
          readFileSync(file, "utf8"),
        )
      )
        return { folder: dirname(file), file };
    }
}
export const isSetUp = (file: string) => readFileSync(file, "utf8").includes(signingFile);

/** Puts one line at the end of the build file, and what it applies next to it. Doing it twice changes nothing. */
export function setUp(from: string) {
  const app = appModule(from);
  if (!app) throw usage("There is no Android app here. Go to the folder of the app first.");
  const { folder, file } = app;
  const kept = join(folder, signingFile);
  const changed: string[] = [];
  if (!existsSync(kept) || readFileSync(kept, "utf8") !== script) {
    replaceFile(kept, script, { mode: 0o644 });
    changed.push(kept);
  }
  const text = readFileSync(file, "utf8");
  if (!text.includes(signingFile)) {
    const line = file.endsWith(".kts") ? `apply(from = "${signingFile}")` : `apply from: "${signingFile}"`;
    replaceFile(file, `${text.trimEnd()}\n\n// Signs a release with the key that Hirz brings.\n${line}\n`, {
      mode: 0o644,
    });
    changed.push(file);
  }
  return changed;
}

/** `key.properties`, where Flutter apps keep the passwords next to the path of the keystore. */
export function readKeyProperties(path: string) {
  const values = Object.fromEntries(
    readFileSync(path, "utf8")
      .split(/\r?\n/)
      .flatMap((line) => {
        const [, name, value] = /^\s*([\w.]+)\s*[=:]\s*(.*?)\s*$/.exec(line) ?? [];
        // The format writes a backslash twice, and a colon with one before it.
        return name ? [[name, value!.replace(/\\(.)/g, "$1")]] : [];
      }),
  );
  const { storeFile, storePassword, keyAlias, keyPassword } = values;
  if (!storeFile) throw usage(`There is no storeFile in ${path}.`);
  // Gradle looks from the module, and people write it from other places as well.
  const near = [join(dirname(path), "app"), dirname(path)].map((folder) => resolve(folder, storeFile));
  const keystore = near.find(existsSync);
  if (!keystore) throw usage(`${basename(storeFile)}, which ${path} names, is not at ${near[0]}.`);
  return { keystore, password: storePassword, alias: keyAlias, keyPassword };
}
