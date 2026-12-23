import { type Found, isText, type Place, scanFile } from "../patch";
import { breaks, kinds, type Pack } from "./pack";

type Commit = Required<Omit<Place, "path">> & { tree: string; parents: string[]; time: number };
type Entry = { name: string; hash: Uint8Array; kind: "file" | "folder" | "other" };
export type Leak = Found & Required<Place>;

function readCommit(commit: string, content: Buffer): Commit {
  const text = content.toString();
  const head = text.slice(0, text.indexOf("\n\n") >>> 0);
  const [, author = "", seconds = "0"] = /^author (.*?) ?<[^>\n]*> (-?\d+)/m.exec(head) ?? [];
  // A date can be anything that somebody typed, also one that no calendar has.
  const time = Math.min(Math.abs(Number(seconds)), 8.64e12) * 1000;
  return {
    ...{ commit, author, time, committedAt: new Date(time).toISOString() },
    tree: /^tree ([0-9a-f]{40})/m.exec(head)?.[1] ?? "",
    parents: [...head.matchAll(/^parent ([0-9a-f]{40})/gm)].map(([, hash]) => hash!),
  };
}
function* entriesOf(bytes: Buffer): Generator<Entry> {
  for (let at = 0; at < bytes.length; ) {
    const space = bytes.indexOf(32, at);
    const end = bytes.indexOf(0, space);
    if (space < 0 || end < 0) return;
    const mode = bytes.toString("latin1", at, space);
    yield {
      name: bytes.toString("utf8", space + 1, end),
      hash: bytes.subarray(end + 1, end + 21),
      // Links to files and to other repositories have no content of their own.
      kind: mode === "40000" ? "folder" : mode.startsWith("100") ? "file" : "other",
    };
    at = end + 21;
  }
}

/** The new commits, each after those that it stands on. */
function commitsOf(pack: Pack): Commit[] {
  const all = new Map<string, Commit>();
  // The newest come first in a pack, so of two from the same second the later one there is the older.
  for (let one = pack.count - 1; one >= 0; one--)
    if (pack.kind(one) === kinds.commit) all.set(pack.hash(one), readCommit(pack.hash(one), pack.read(one)));
  const order: Commit[] = [];
  const seen = new Set<string>();
  for (const first of [...all.values()].sort((a, b) => a.time - b.time)) {
    const open = [first];
    for (let commit = open.at(-1); commit; commit = open.at(-1)) {
      const before = commit.parents.map((hash) => all.get(hash)).find((one) => one && !seen.has(one.commit));
      if (before && !seen.has(commit.commit)) {
        open.push(before);
        continue;
      }
      open.pop();
      if (seen.has(commit.commit)) continue;
      seen.add(commit.commit);
      order.push(commit);
    }
  }
  return order;
}

/**
 * One file of a commit. `undefined` when the pack does not say, because it is
 * as it was before, and `null` when the commit does not have it.
 */
export function fileAt(pack: Pack, commit: string, path: string): string | null | undefined {
  const own = pack.find(commit);
  let at = own === undefined ? undefined : pack.find(readCommit(commit, pack.read(own)).tree);
  for (const name of path.split("/")) {
    if (at === undefined) return undefined;
    const entry = [...entriesOf(pack.read(at))].find((one) => one.name === name);
    if (!entry) return null;
    at = pack.find(entry.hash);
  }
  return at === undefined ? undefined : pack.read(at).toString();
}

/**
 * Every secret in what is new, with the first commit that brought it. A file
 * that did not change is not in the pack, and then there is nothing to read.
 */
export async function scanHistory(
  pack: Pack,
  { largest = 5_000_000, most = 5000, signal }: { largest?: number; most?: number; signal?: AbortSignal } = {},
): Promise<{ leaks: Leak[]; commits: number; files: number; more: boolean }> {
  const pause = breaks(signal);
  const commits = commitsOf(pack);
  /** The commit in which each object came, plus one. Oldest first, so the first one that finds it is right. */
  const since = new Int32Array(pack.count);
  const paths = new Map<number, string>();
  for (const [index, commit] of commits.entries()) {
    const root = pack.find(commit.tree);
    if (root === undefined || since[root]) continue;
    since[root] = index + 1;
    const open: [number, string][] = [[root, ""]];
    for (let next = open.pop(); next; next = open.pop()) {
      const [folder, path] = next;
      for (const { name, hash, kind } of entriesOf(pack.read(folder))) {
        const one = kind === "other" ? undefined : pack.find(hash);
        if (one === undefined || since[one]) continue;
        since[one] = index + 1;
        if (kind === "folder") open.push([one, `${path}${name}/`]);
        else paths.set(one, path + name);
      }
      await pause();
    }
  }
  /** Where each one was first. Reading goes in the order of the pack, which is not that of time. */
  const found = new Map<string, { leak: Leak; since: number }>();
  let [files, more] = [0, false];
  for (let one = 0; one < pack.count; one++) {
    const path = paths.get(one);
    if (path === undefined || pack.kind(one) !== kinds.blob) continue;
    const content = pack.read(one);
    if (content.length > largest || !isText(content)) continue;
    files++;
    const { commit, author, committedAt } = commits[since[one]! - 1]!;
    for (const leak of scanFile(content.toString(), { path, commit, author, committedAt })) {
      const key = `${path}\0${leak.value}`;
      const before = found.get(key);
      if (before ? before.since > since[one]! : found.size < most)
        found.set(key, { leak: leak as Leak, since: since[one]! });
      else more ||= !before;
    }
    await pause();
  }
  const leaks = [...found.values()].sort((a, b) => a.since - b.since).map(({ leak }) => leak);
  return { leaks, commits: commits.length, files, more };
}
