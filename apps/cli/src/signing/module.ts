import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { replaceFile } from "../files";
import { exits, Stop } from "../output";
import { cacheFolder } from "../store";

/** The programs that other programs load, by system. They come from the folder `native` and are part of this one. */
const names = {
  linux: { pkcs11: "libhirz_pkcs11.so" },
  darwin: { pkcs11: "libhirz_pkcs11.dylib" },
  win32: { pkcs11: "hirz_pkcs11.dll", windows: "hirz_ksp.dll" },
} as const;
type Module = "pkcs11" | "windows";

/** A program that was built holds them. In this repository they lie where `bun tools/native.ts` puts them. */
async function bytesOf(name: string) {
  const inside = Bun.embeddedFiles.find((one) => basename((one as File).name) === name);
  if (inside) return Buffer.from(await inside.arrayBuffer());
  const built = join(import.meta.dir, `../../../../native/dist/${process.platform}-${process.arch}/${name}`);
  return existsSync(built) ? readFileSync(built) : undefined;
}
/** Puts the module where a program can load it, and says where that is. */
export async function moduleFile(kind: Module = "pkcs11") {
  const name = (names[process.platform as keyof typeof names] as Partial<Record<Module, string>> | undefined)?.[kind];
  const bytes = name && (await bytesOf(name));
  if (!bytes)
    throw new Stop(
      "There is no module for this system.",
      "no_module",
      exits.failed,
      "Take the hirz that you download.",
    );
  const file = join(cacheFolder(), name);
  if (!existsSync(file) || !readFileSync(file).equals(bytes)) replaceFile(file, bytes, { mode: 0o755 });
  return file;
}
/** What the module starts to reach the server: this very program. Run from its source it is found by its name instead. */
export const ownProgram = () => (Bun.embeddedFiles.length ? { HIRZ_CLI: process.execPath } : {});
