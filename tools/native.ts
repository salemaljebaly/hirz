import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { $ } from "bun";

/**
 * Builds the modules that other programs load, from `native`. Without a name
 * they are built for this machine. For another system cargo-zigbuild brings
 * the linker, and rustup the library of Rust.
 *
 *     bun tools/native.ts [linux-x64 | windows-x64 | all …]
 */
const root = resolve(import.meta.dir, "..");
const pkcs11 = (file: string) => ({ "hirz-pkcs11": file });
const targets = {
  "linux-x64": ["x86_64-unknown-linux-gnu", pkcs11("libhirz_pkcs11.so")],
  "linux-arm64": ["aarch64-unknown-linux-gnu", pkcs11("libhirz_pkcs11.so")],
  "linux-x64-musl": ["x86_64-unknown-linux-musl", pkcs11("libhirz_pkcs11.so")],
  "linux-arm64-musl": ["aarch64-unknown-linux-musl", pkcs11("libhirz_pkcs11.so")],
  "darwin-x64": ["x86_64-apple-darwin", pkcs11("libhirz_pkcs11.dylib")],
  "darwin-arm64": ["aarch64-apple-darwin", pkcs11("libhirz_pkcs11.dylib")],
  "windows-x64": ["x86_64-pc-windows-gnu", { ...pkcs11("hirz_pkcs11.dll"), "hirz-ksp": "hirz_ksp.dll" }],
} as const satisfies Record<string, [string, Record<string, string>]>;
export type NativeTarget = keyof typeof targets;
export const nativeTargets = Object.keys(targets) as NativeTarget[];
/** Old enough for every Linux that still gets updates. */
const glibc = "2.28";

/** Builds something of `native` for another system. */
export const zigbuild = (args: string[], env: Record<string, string | undefined> = process.env) =>
  $`uvx --from cargo-zigbuild@0.25.1 --with ziglang==0.17.1 cargo-zigbuild zigbuild ${args}`
    .cwd(join(root, "native"))
    .env(env)
    .quiet();

/** A Windows module says when it was linked. The linker cannot leave that out, so it is taken out here. */
function timeless(file: string): Buffer {
  const bytes = readFileSync(file);
  if (file.endsWith(".dll")) bytes.writeUInt32LE(0, bytes.readUInt32LE(0x3c) + 8);
  return bytes;
}

export async function buildNative(target: NativeTarget, { here = false } = {}): Promise<string[]> {
  const [triple, crates] = targets[target];
  const names = Object.keys(crates).flatMap((name) => ["-p", name]);
  // A library for musl has to use the one of the system that loads it.
  const musl = triple.endsWith("musl") ? ["-C", "target-feature=-crt-static"] : [];
  // Where the sources lay would otherwise be written into the module.
  const places = { [join(root, "native")]: "hirz", [process.env.CARGO_HOME ?? join(homedir(), ".cargo")]: "cargo" };
  const nowhere = Object.entries(places).map(([from, to]) => `--remap-path-prefix=${from}=${to}`);
  // On a Mac the linker writes down where the module and its parts lay, also when all of that is taken off later.
  const mac = triple.endsWith("darwin") ? ["-Clink-arg=-Wl,-install_name,@rpath/hirz", "-Clink-arg=-Wl,-S"] : [];
  const env = { ...process.env, CARGO_ENCODED_RUSTFLAGS: [...musl, ...mac, ...nowhere].join("\x1f") };
  const args = ["--release", "--locked", ...names];
  if (here) await $`cargo build ${args} --target ${triple}`.cwd(join(root, "native")).env(env).quiet();
  else {
    // In the folder, because the compiler is chosen by a file there.
    await $`rustup target add ${triple}`.cwd(join(root, "native")).quiet();
    const zig = triple.endsWith("linux-gnu") ? `${triple}.${glibc}` : triple;
    await zigbuild([...args, "--target", zig], env);
  }
  const folder = join(root, "native/dist", target.replace("windows", "win32"));
  mkdirSync(folder, { recursive: true });
  return Object.values(crates).map((file) => {
    writeFileSync(join(folder, file), timeless(join(root, "native/target", triple, "release", file)));
    return join(folder, file);
  });
}

if (import.meta.main) {
  const [first, ...rest] = process.argv.slice(2);
  const wanted = first === "all" ? nativeTargets : first ? [first, ...rest] : [];
  const files: string[] = [];
  // One after the other, because each of them already uses every processor.
  for (const one of wanted) files.push(...(await buildNative(one as NativeTarget)));
  if (!wanted.length)
    files.push(...(await buildNative(`${process.platform}-${process.arch}` as NativeTarget, { here: true })));
  for (const file of files) console.info(file);
}
