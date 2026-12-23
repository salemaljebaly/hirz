import { type Finding, scan } from "./index";

export type Place = { path: string; commit?: string; author?: string; committedAt?: string };
export type Found = Finding & Place & { fingerprint: string };

/**
 * Recognises a finding again when lines move, so that somebody can say once
 * that it may stay. It is made of the line around the secret. Of the secret
 * itself it tells eight bits: enough to notice that another one stands there
 * now, and too little to try passwords against it.
 */
export function fingerprint(path: string, { rule, value }: Finding, text: string, at: number): string {
  const begin = text.lastIndexOf("\n", at - 1) + 1;
  const end = text.indexOf("\n", at + value.length);
  const line = `${text.slice(begin, at)}\0${text.slice(at + value.length, end < 0 ? undefined : end)}`.trim();
  const hash = (content: string) => new Bun.CryptoHasher("sha256").update(content).digest("hex");
  return `${hash(JSON.stringify([path, rule, line])).slice(0, 14)}${hash(JSON.stringify([path, value])).slice(0, 2)}`;
}
/** Pictures and programs have a zero somewhere at their start. git tells them by the same sign. */
export const isText = (bytes: Uint8Array) => !bytes.subarray(0, 8000).includes(0);
/** The file of a repository that says which findings may stay. */
export const allowedName = ".hirz-allow";
/** One line each: the fingerprint, and after a `#` why it may stay. */
export const allowedIn = (text: string) =>
  new Set(
    text
      .split("\n")
      .map((line) => line.replace(/#.*/, "").trim())
      .filter(Boolean),
  );
export const scanFile = (text: string, place: Place): Found[] =>
  scan(text, place.path).map((one) => ({ ...one, ...place, fingerprint: fingerprint(place.path, one, text, one.at) }));

/** Finds what the added lines of one file bring in. The lines around them only help to understand it. */
export function scanHunks(hunks: string, place: Place): Found[] {
  const found: Found[] = [];
  for (const hunk of hunks.split(/^(?=@@ -)/m)) {
    const head = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@.*\r?\n/.exec(hunk);
    if (!head) continue;
    const added: boolean[] = [];
    let text = "";
    for (const line of hunk.slice(head[0].length).split("\n")) {
      if (line[0] !== "+" && line[0] !== " ") continue;
      added.push(line[0] === "+");
      text += `${line.slice(1)}\n`;
    }
    if (!added.includes(true)) continue;
    for (const one of scanFile(text, place)) {
      const last = one.line + one.value.split("\n").length;
      if (added.slice(one.line - 1, last - 1).includes(true))
        found.push({ ...one, line: one.line + Number(head[1]) - 1 });
    }
  }
  return found;
}

/** Stands before each commit in what `gitLog` asks for. No file can hold it, since a patch begins every line with a sign. */
const commitMark = "\u0001";
/** What to ask git for, so that `scanPatch` can read it whatever the person's own settings are. */
export const patchOptions = [
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--src-prefix=a/",
  "--dst-prefix=b/",
  "--no-renames",
  "--diff-filter=AM",
  "--patch",
];
export const logFormat = `--format=${commitMark}%H%x09%aI%x09%an`;

/** git writes a name with a tab, a quote or a line end between quotes. */
const plain = (name: string) =>
  name.replace(/\\([tnr"\\]|[0-7]{3})/g, (_, sign: string) =>
    sign.length === 3 ? String.fromCharCode(Number.parseInt(sign, 8)) : ({ t: "\t", n: "\n", r: "\r" }[sign] ?? sign),
  );
/** Reads a patch while it arrives, so a history of any length needs the memory of one file. */
export async function* scanPatch(
  stream: ReadableStream<Uint8Array>,
  seen?: { files: number; commits: number },
): AsyncGenerator<Found> {
  const decoder = new TextDecoder();
  let rest = "";
  let commit: Omit<Place, "path"> = {};
  function* read(part: string): Generator<Found> {
    if (part.startsWith(commitMark)) {
      const [hash, at, author] = part.slice(1, part.indexOf("\n") < 0 ? undefined : part.indexOf("\n")).split("\t");
      commit = { commit: hash!, committedAt: at!, author: author ?? "" };
      if (seen) seen.commits++;
      return;
    }
    const path = /^\+\+\+ (?:"b\/(.*)"|b\/(.*?))\t?\r?$/m.exec(part.slice(0, 5000));
    if (!path) return;
    if (seen) seen.files++;
    yield* scanHunks(part.slice(path.index), { path: path[1] ? plain(path[1]) : path[2]!, ...commit });
  }
  const border = new RegExp(`\\n(?=diff --git |${commitMark})`);
  for await (const chunk of stream) {
    rest += decoder.decode(chunk, { stream: true });
    // Only the last part can still grow.
    if (!border.test(rest)) continue;
    const parts = rest.split(border);
    rest = parts.pop()!;
    for (const part of parts) yield* read(part);
  }
  yield* read(rest + decoder.decode());
}
