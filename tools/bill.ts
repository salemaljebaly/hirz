/**
 * What is inside a release, as CycloneDX: every package that is part of a
 * program, from the lock files, and the images that ours start from. Tools that
 * only build or test are not in it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { version } from "@hirz/config";

const root = join(import.meta.dir, "..");
const programs = ["apps/api", "apps/web", "apps/cli", "apps/operator"];
type Needs = Record<string, string>;
type About = { dependencies?: Needs; optionalDependencies?: Needs };
type Lock = {
  workspaces: Record<string, About & { name: string }>;
  packages: Record<string, [string, string?, About?, string?]>;
};
type Component = { "bom-ref": string; type: string; name: string; version?: string; purl: string } & object;

/** The name as npm writes it, with its owner apart, for an address of a package. */
const purlOf = (id: string) => {
  const at = id.lastIndexOf("@");
  return `pkg:npm/${id.slice(0, at).replace("@", "%40")}@${id.slice(at + 1)}`;
};
/** Next.js can make pictures smaller with it. We have none, and `next.config.ts` leaves it out. */
const left = "sharp";
const needsOf = (about: About = {}) =>
  Object.keys({ ...about.dependencies, ...about.optionalDependencies }).filter((name) => name !== left);

/** All that the programs load, with what each of them needs itself. */
export function packages(lock: Lock) {
  const found = new Map<string, { component: Component; needs: string[] }>();
  /** A package takes the nearest copy, first below itself, then below each one that it stands in. */
  const nearest = (place: string[], name: string) => {
    for (let depth = place.length; depth >= 0; depth--) {
      const key = [...place.slice(0, depth), name].join("/");
      if (lock.packages[key]) return { key, place: [...place.slice(0, depth), name], entry: lock.packages[key] };
    }
    return undefined;
  };
  const seen = new Set<string>();
  const follow = (place: string[], about: About): string[] =>
    needsOf(about).flatMap((name) => {
      const next = nearest(place, name);
      // Something optional, for another system, may not be in the file.
      if (!next) return [];
      const [id, , more, sum] = next.entry;
      if (id.includes("@workspace:")) {
        const inside = lock.workspaces[id.split("@workspace:")[1]!]!;
        if (seen.has(next.key)) return [];
        seen.add(next.key);
        return follow([name], inside);
      }
      const ref = purlOf(id);
      if (!seen.has(next.key)) {
        seen.add(next.key);
        const at = id.lastIndexOf("@");
        const hash = sum && Buffer.from(sum.replace("sha512-", ""), "base64").toString("hex");
        const component = {
          ...{ "bom-ref": ref, type: "library", name: id.slice(0, at), version: id.slice(at + 1), purl: ref },
          ...(hash && { hashes: [{ alg: "SHA-512", content: hash }] }),
        };
        const kept = found.get(ref) ?? { component, needs: [] };
        found.set(ref, kept);
        kept.needs = [...new Set([...kept.needs, ...follow(next.place, more ?? {})])].sort();
      }
      return [ref];
    });
  const direct = programs.flatMap((path) => follow([lock.workspaces[path]!.name], lock.workspaces[path]!));
  return { found, direct: [...new Set(direct)].sort() };
}

const python = (text: string) =>
  [...text.matchAll(/^([\w.-]+)(?:\[\w+\])?==([\w.]+)/gm)].map(([, name, release]) => {
    const purl = `pkg:pypi/${name!.toLowerCase()}@${release}`;
    return { "bom-ref": purl, type: "library", name: name!, version: release!, purl };
  });
/** What the modules for signing are built from, of which our own three have no source. */
export const crates = (text: string) =>
  (Bun.TOML.parse(text) as { package: { name: string; version: string; source?: string; checksum?: string }[] }).package
    .filter(({ source }) => source)
    .map(({ name, version: release, checksum }) => {
      const purl = `pkg:cargo/${name}@${release}`;
      const hashes = [{ alg: "SHA-256", content: checksum! }];
      return { "bom-ref": purl, type: "library", name, version: release, purl, hashes };
    });
/** The images are named by what is in them, never by a name that can move. */
export const bases = (text: string) =>
  [...new Set([...text.matchAll(/^(?:FROM| +image:) ([\w./-]+):([\w.-]+)@(sha256:\w{64})/gm)].map(([all]) => all))].map(
    (line) => {
      const [, name, tag, digest] = /([\w./-]+):([\w.-]+)@(sha256:\w{64})/.exec(line)!;
      const purl = `pkg:docker/${name}@${digest!.replace(":", "%3A")}?tag=${tag}`;
      return { "bom-ref": purl, type: "container", name: name!, version: tag!, purl };
    },
  );

export function bill(commit: { id: string; time: string }) {
  const read = (file: string) => readFileSync(join(root, file), "utf8");
  // The lock file is JSON with commas at the end of lists.
  const lock = JSON.parse(read("bun.lock").replaceAll(/,(\s*[}\]])/g, "$1")) as Lock;
  const { found, direct } = packages(lock);
  const others = [
    ...python(read("deploy/database/requirements.txt")),
    ...crates(read("native/Cargo.lock")),
    ...bases(read("Dockerfile") + read("compose.yaml")),
  ];
  const byRef = (a: Component, b: Component) => (a["bom-ref"] < b["bom-ref"] ? -1 : 1);
  const unique = new Map(others.map((one) => [one["bom-ref"], one]));
  const purl = `pkg:github/salemaljebaly/hirz@v${version}`;
  const id = new Bun.CryptoHasher("sha256").update(commit.id).digest("hex");
  const uuid = `${id.slice(0, 8)}-${id.slice(8, 12)}-5${id.slice(13, 16)}-a${id.slice(17, 20)}-${id.slice(20, 32)}`;
  return {
    $schema: "http://cyclonedx.org/schema/bom-1.6.schema.json",
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    serialNumber: `urn:uuid:${uuid}`,
    version: 1,
    metadata: {
      timestamp: new Date(Number(commit.time) * 1000).toISOString(),
      component: {
        ...{ "bom-ref": purl, type: "application", name: "hirz", version, purl },
        licenses: [{ license: { id: "Apache-2.0" } }],
      },
    },
    components: [...[...found.values()].map(({ component }) => component), ...unique.values()].sort(byRef),
    dependencies: [
      { ref: purl, dependsOn: [...direct, ...[...unique.keys()].sort()] },
      ...[...found].sort(([a], [b]) => (a < b ? -1 : 1)).map(([ref, { needs }]) => ({ ref, dependsOn: needs })),
    ],
  };
}
