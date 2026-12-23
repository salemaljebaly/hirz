/**
 * Everything that a release is made of, in `dist/release`. The same commit gives
 * the same bytes on any machine, so whoever wants to can build it again and
 * compare. Needs Docker with a builder that can write other platforms:
 *
 *   docker buildx create --use --driver docker-container
 *   bun run release                                      only builds
 *   bun run release --push ghcr.io/salemaljebaly/hirz    sends the images there too
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { version as current } from "@hirz/config";
import { $ } from "bun";
import { bill } from "./bill";
import { buildNative, type NativeTarget, nativeTargets } from "./native";

const root = join(import.meta.dir, "..");
const home = "ghcr.io/salemaljebaly/hirz";
const repository = "https://github.com/salemaljebaly/hirz";
const sha256 = (bytes: string | Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
const read = (file: string) => readFileSync(join(root, file), "utf8");
/** A replacement that has nothing to replace would quietly publish the wrong thing. */
function swap(text: string, from: string | RegExp, to: string) {
  const changed = text.replaceAll(from, to);
  if (changed === text) throw new Error(`There is no ${from} to replace.`);
  return changed;
}

/** What each image is called, and the digest of what was built. */
export type Digests = Record<string, string>;
export const targets = ["server", "web", "tools", "database", "cli", "operator"];
const platforms = ["linux/amd64", "linux/arm64"];

type Files = Record<string, string | Uint8Array>;
/** Without names, times and an order that differ from one machine to the next. */
async function archive(files: Files) {
  const folder = (await $`mktemp -d`.text()).trim();
  try {
    for (const [name, content] of Object.entries(files)) await Bun.write(join(folder, name), content);
    const same = ["--sort=name", "--mtime=@0", "--owner=0", "--group=0", "--numeric-owner", "--mode=u+rw,go+r"];
    const names = [...new Set(Object.keys(files).map((name) => name.split("/")[0]!))].sort();
    return Bun.gzipSync(await $`tar ${same} -cf - ${names}`.cwd(folder).quiet().arrayBuffer(), { level: 9 });
  } finally {
    rmSync(folder, { recursive: true });
  }
}

/** A chart that takes the images of this version by their digests. */
async function chart(folder: string, name: string, version: string, digests: Digests) {
  const files: Files = {};
  for (const file of new Bun.Glob("**/*").scanSync({ cwd: join(root, folder), dot: true }))
    files[`${name}/${file}`] = read(join(folder, file));
  const about = `${name}/Chart.yaml`;
  const values = `${name}/values.yaml`;
  files[about] = swap(files[about] as string, /^(version|appVersion): .*$/gm, `$1: "${version}"`);
  const text = files[values] as string;
  if (Object.keys(digests).length)
    files[values] =
      name === "hirz"
        ? swap(
            swap(text, /^ {2}repository: hirz$/gm, `  repository: ${home}`),
            /^ {2}digests: \{\}$/gm,
            `  digests: ${JSON.stringify(digests)}`,
          )
        : swap(
            text,
            /repository: hirz\/(\w+)\n( +)tag: ""/g,
            `repository: ${home}/$1\n$2tag: "${version}@$1"`,
          ).replaceAll(/@(\w+)"$/gm, (_, image: string) => `@${digests[image]}"`);
  return archive(files);
}

/** What somebody downloads to run a server, at any of the places. */
export async function files(out: string, version: string = current, digests: Digests = {}) {
  mkdirSync(out, { recursive: true });
  const write = (name: string, content: string | Uint8Array) => writeFileSync(join(out, name), content);
  const mine = ["hirz-server", "hirz-backup.service", "hirz-backup.timer", "hirz-last-backup.service"];
  const pinned = /(image: \$\{HIRZ_IMAGES:-hirz\}\/(\w+):\$\{HIRZ_VERSION:-latest\})/g;
  const compose = read("compose.yaml").replaceAll(pinned, (all, _, name: string) =>
    digests[name] ? `${all}@${digests[name]}` : all,
  );
  const server = await archive({
    "compose.yaml": compose,
    ...Object.fromEntries(mine.map((name) => [name, read(`deploy/server/${name}`)])),
  });
  write("hirz-server.tar.gz", server);
  const install = swap(read("deploy/server/install.sh"), "version=@VERSION@", `version=${version}`);
  write("install.sh", swap(install, "@SHA256@", sha256(server)));
  write("hirz-chart.tgz", await chart("deploy/kubernetes/server", "hirz", version, digests));
  write("hirz-operator-chart.tgz", await chart("deploy/kubernetes/operator", "hirz-operator", version, digests));
  write("hirz.yaml", read("deploy/aws/hirz.yaml"));
  write("hirz.json", read("deploy/azure/hirz.json"));
}

/** The command line for one system, with the modules for signing inside it. The one for x64 also runs without AVX2. */
export async function commandLine(target: NativeTarget, file: string, { here = false } = {}) {
  const modules = await buildNative(target, { here });
  // Where the source lay would otherwise be written into the program.
  const nowhere = ["--define", '__filename="hirz"', "--define", '__dirname="."'];
  const flags = ["--minify", ...nowhere, "--external", "cpu-features", "--external", "*.node"];
  // The program finds a module again by its name.
  const inside = ["--asset-naming=[name].[ext]", ...modules.flatMap((one) => ["--loader", `${extname(one)}:file`])];
  const built = here ? [] : [`--target=bun-${target.replace("x64", "x64-baseline")}`];
  await $`bun build --compile ${flags} ${inside} ${built} --outfile ${file} apps/cli/src/main.ts ${modules}`
    .cwd(root)
    .quiet();
}
async function programs(out: string) {
  for (const target of nativeTargets) await commandLine(target, join(out, `hirz-${target}`));
}

/** Builds each image for every platform. Its digest is the same whether it is sent somewhere or not. */
async function images(out: string, commit: Commit, to?: string): Promise<Digests> {
  const { HTTPS_PROXY: proxy, NODE_EXTRA_CA_CERTS: ca } = process.env;
  const world = [
    ...(proxy ? ["--build-arg", `HTTPS_PROXY=${proxy}`] : []),
    ...(ca ? ["--secret", `id=ca,src=${ca}`] : []),
  ];
  const digests: Digests = {};
  // The files as the commit has them, and as old as it is. Otherwise an image keeps when each one was written here.
  const source = mkdtempSync(join(tmpdir(), "hirz-source-"));
  await $`git archive ${commit.id} | tar -xf - -C ${source}`.cwd(root).quiet();
  for (const target of targets) {
    const about = join(out, `${target}.about.json`);
    const kept = to
      ? `type=image,name=${to}/${target}:${current},push=true`
      : `type=oci,dest=${join(out, `${target}.oci.tar`)}`;
    const same = [
      ...["--build-arg", `SOURCE_DATE_EPOCH=${commit.time}`, "--build-arg", `SOURCE_COMMIT=${commit.id}`],
      ...["--provenance=false", "--sbom=false", "--output", `${kept},rewrite-timestamp=true`],
      ...["--platform", (process.env.HIRZ_PLATFORMS ?? platforms.join(",")).trim()],
    ];
    await $`docker buildx build --target ${target} ${world} ${same} --metadata-file ${about} .`.cwd(source).quiet();
    digests[target] = (await Bun.file(about).json())["containerimage.digest"];
    rmSync(about);
  }
  rmSync(source, { recursive: true, force: true });
  return digests;
}

type Commit = { id: string; time: string };
async function commitOf(): Promise<Commit> {
  if ((await $`git status --porcelain`.cwd(root).quiet().text()).trim())
    throw new Error("There are changes that are in no commit, so nobody could build this again.");
  const [id, time] = (await $`git log -1 --format=%H\ %ct`.cwd(root).quiet().text()).trim().split(" ");
  return { id: id!, time: time! };
}

/** From which commit each file and image was made, and how, in the words of SLSA. This is what gets signed. */
function provenance(commit: Commit, sums: Record<string, string>, digests: Digests) {
  const subject = [
    ...Object.entries(sums).map(([name, sum]) => ({ name, digest: { sha256: sum } })),
    ...Object.entries(digests).map(([name, digest]) => ({
      name: `${home}/${name}`,
      digest: { sha256: digest.replace("sha256:", "") },
    })),
  ];
  const ref = `refs/tags/v${current}`;
  return {
    _type: "https://in-toto.io/Statement/v1",
    subject,
    predicateType: "https://slsa.dev/provenance/v1",
    predicate: {
      buildDefinition: {
        buildType: `${repository}/blob/main/docs/releases.md`,
        externalParameters: { source: { uri: `git+${repository}@${ref}` }, command: "bun run release" },
        resolvedDependencies: [{ uri: `git+${repository}@${ref}`, digest: { gitCommit: commit.id } }],
      },
      runDetails: { builder: { id: `${repository}/.github/workflows/release.yml@${ref}` } },
    },
  };
}

export async function release(out: string, to?: string) {
  const commit = await commitOf();
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const digests = await images(out, commit, to);
  await Promise.all([files(out, current, digests), programs(out)]);
  writeFileSync(join(out, "images.json"), `${JSON.stringify(digests, null, 2)}\n`);
  writeFileSync(join(out, "hirz.cdx.json"), `${JSON.stringify(bill(commit), null, 2)}\n`);
  const names = [...new Bun.Glob("*").scanSync(out)].filter((name) => !name.endsWith(".oci.tar")).sort();
  const sums = Object.fromEntries(
    await Promise.all(names.map(async (name) => [name, sha256(await Bun.file(join(out, name)).bytes())] as const)),
  );
  const list = names.map((name) => `${sums[name]}  ${name}\n`).join("");
  writeFileSync(join(out, "SHA256SUMS"), list);
  const statement = provenance(commit, { ...sums, SHA256SUMS: sha256(list) }, digests);
  writeFileSync(join(out, "provenance.json"), JSON.stringify(statement));
}

if (import.meta.main) {
  const at = process.argv.indexOf("--push");
  await release(join(root, "dist/release"), at > 0 ? process.argv[at + 1] : undefined);
}
