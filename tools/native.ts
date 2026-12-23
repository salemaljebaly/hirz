import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { $ } from "bun";

/**
 * Builds the modules that other programs load, from `native`. Without a name
 * they are built for this machine. For another system cargo-zigbuild brings
 * the linker, and rustup the library of Rust.
 *
 *     bun tools/native.ts [linux-x64 | windows-x64 | all …]
 *     bun tools/native.ts screen [--check]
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

/** Where the sources lay would otherwise be written into what is built. */
function nameless(flags: string[]) {
  const places = { [join(root, "native")]: "hirz", [process.env.CARGO_HOME ?? join(homedir(), ".cargo")]: "cargo" };
  const nowhere = Object.entries(places).map(([from, to]) => `--remap-path-prefix=${from}=${to}`);
  return { ...process.env, CARGO_ENCODED_RUSTFLAGS: [...flags, ...nowhere].join("\x1f") };
}

export async function buildNative(target: NativeTarget, { here = false } = {}): Promise<string[]> {
  const [triple, crates] = targets[target];
  const names = Object.keys(crates).flatMap((name) => ["-p", name]);
  // A library for musl has to use the one of the system that loads it.
  const musl = triple.endsWith("musl") ? ["-C", "target-feature=-crt-static"] : [];
  // On a Mac the linker writes down where the module and its parts lay, also when all of that is taken off later.
  const mac = triple.endsWith("darwin") ? ["-Clink-arg=-Wl,-install_name,@rpath/hirz", "-Clink-arg=-Wl,-S"] : [];
  const env = nameless([...musl, ...mac]);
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

/** Speaks RDP. It is WebAssembly, so one file is for every machine, and it lies among the sources. */
export async function buildScreen(): Promise<Buffer> {
  const triple = "wasm32-wasip1";
  const folder = join(root, "native");
  await $`rustup target add ${triple}`.cwd(folder).quiet();
  await $`cargo build --release --locked -p hirz-screen --target ${triple}`.cwd(folder).env(nameless([])).quiet();
  return readFileSync(join(folder, "target", triple, "release/hirz_screen.wasm"));
}
type Crate = { name: string; version: string; license: string | null; manifest_path: string };
/** The module lies among our sources, so the licences of everything in it lie beside it. */
async function screenNotices(): Promise<string> {
  const folder = join(root, "native");
  const tree = await $`cargo tree -p hirz-screen --target wasm32-wasip1 -e normal --prefix none --locked`
    .cwd(folder)
    .quiet()
    .text();
  const inside = new Set(tree.split("\n").map((line) => line.split(" ").slice(0, 2).join(" ")));
  const { packages } = await $`cargo metadata --format-version 1 --locked`.cwd(folder).quiet().json();
  const texts = new Map<string, string[]>();
  for (const { name, version, license, manifest_path } of packages as Crate[]) {
    if (!inside.has(`${name} v${version}`) || manifest_path.startsWith(folder)) continue;
    const place = dirname(manifest_path);
    const files = readdirSync(place).filter((file) => /^(licen[cs]e|copying|notice|unlicense)/i.test(file));
    const found = files.map((file) => join(place, file)).filter((file) => statSync(file).isFile());
    const own = found.map((file) => readFileSync(file, "utf8").replaceAll("\r\n", "\n").trim());
    for (const text of own.length ? own : [`Its package says only: ${license}`])
      texts.set(text, [...(texts.get(text) ?? []), `${name} ${version} (${license})`]);
  }
  const parts = [...texts].map(([text, names]) => `${names.toSorted().join("\n")}\n\n${text}\n`).toSorted();
  return ["What screen.wasm is made of, and the licences of it.\n", ...parts].join(`\n${"=".repeat(80)}\n\n`);
}

const screenFolder = join(root, "packages/screen");
async function screen(check: boolean) {
  const made = { "screen.wasm": await buildScreen(), "NOTICES.txt": Buffer.from(await screenNotices()) };
  for (const [name, bytes] of Object.entries(made)) {
    const file = join(screenFolder, name);
    if (!check) writeFileSync(file, bytes);
    else if (!bytes.equals(readFileSync(file)))
      throw new Error(`packages/screen/${name} is not what native/screen makes. Run \`bun tools/native.ts screen\`.`);
  }
  return screenFolder;
}

if (import.meta.main) {
  const [first, ...rest] = process.argv.slice(2);
  if (first === "screen") {
    console.info(await screen(rest.includes("--check")));
    process.exit();
  }
  const wanted = first === "all" ? nativeTargets : first ? [first, ...rest] : [];
  const files: string[] = [];
  // One after the other, because each of them already uses every processor.
  for (const one of wanted) files.push(...(await buildNative(one as NativeTarget)));
  if (!wanted.length)
    files.push(...(await buildNative(`${process.platform}-${process.arch}` as NativeTarget, { here: true })));
  for (const file of files) console.info(file);
}
