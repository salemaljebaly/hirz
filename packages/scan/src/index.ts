import { named } from "./named";
import { rules } from "./rules";
import { entropy, isRandom, isStandIn } from "./values";

export * from "./patch";
export { rules } from "./rules";

export type Finding = {
  rule: string;
  /** What it is, for a person. */
  title: string;
  /** What the file calls it, where it has a name. */
  name?: string;
  /** From 1, as editors count. */
  line: number;
  column: number;
  /** Where it stands in the text. */
  at: number;
  /** The secret itself. Whoever asks must not store it: `cover` is what may be shown. */
  value: string;
};

/** Written by a program from other files, so a random text in them is a checksum. */
const lockFile =
  /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lock|deno\.lock|go\.sum|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|composer\.lock|Gemfile\.lock|Podfile\.lock|pubspec\.lock|packages\.lock\.json|flake\.lock|mix\.lock|\.terraform\.lock\.hcl)$/;
const packed = /\.(?:min\.(?:js|css)|map|svg|ipynb|csv|tsv)$|(?:^|\/)\.yarn\/(?:releases|plugins)\//i;

type Raw = Pick<Finding, "rule" | "title" | "at" | "value"> & { name?: string };
const titles = { password: "Password", token: "Token or secret", key: "Key" } as const;

const heads = /-----BEGIN ((?:[A-Z0-9]+ ){0,3})PRIVATE KEY(?: BLOCK)?-----([\s\S]{40,20000}?)-----END /g;
function* privateKeys(text: string): Generator<Raw> {
  if (!text.includes("PRIVATE KEY")) return;
  for (const match of text.matchAll(heads)) {
    // Escaped line ends in JSON, quotes and signs of a program around each line, and headers such as `Proc-Type:`.
    const body = (match[2]!.replace(/\\[nrt]/g, "\n").match(/^[\s"'`+>#*/]*[A-Za-z0-9+/]{20,}={0,2}/gm) ?? []).join("");
    if (body.length < 60 || entropy(body) < 4) continue;
    const kind = match[1]!.trim();
    yield {
      rule: "private-key",
      title: `${kind ? `${kind} private` : "Private"} key`,
      at: match.index,
      value: match[0],
    };
  }
  const putty = /PuTTY-User-Key-File-\d: [\s\S]{0,2000}?Private-Lines: \d+\r?\n([A-Za-z0-9+/=\r\n]{40,})/.exec(text);
  if (putty) yield { rule: "private-key", title: "PuTTY private key", at: putty.index, value: putty[1]! };
}

const here =
  /^(?:localhost|127\.|0\.0\.0\.0|\[?::1|host\.docker\.internal|example\.|[\w.-]+\.(?:example|test|invalid|localhost|local)(?:$|[:/])|[\w-]+(?:$|[:/?]))|(?:^|\.)example\.(?:com|org|net)/i;
function* addresses(text: string): Generator<Raw> {
  if (!text.includes("://")) return;
  for (const match of text.matchAll(
    /([a-z][a-z0-9+.-]{1,30}):\/\/([^\s:/@"'`<>?#]{0,120}):([^\s/@"'`<>#\\]{3,200})@([\w.[\]-]{1,120}(?::\d+)?)/gi,
  )) {
    const [, , user, value, host] = match as unknown as [string, string, string, string, string];
    if (
      isStandIn(value) ||
      /^\$|%[sdv]$|^[A-Z]+(?:_[A-Z]+)*$/.test(value) ||
      /^(?:pass|password|passwd|pwd|token|secret|pw)$/i.test(value)
    )
      continue;
    // On this machine, a password that is its own user is what every guide begins with.
    if (here.test(host) && !isRandom(value)) continue;
    const name = user && !isStandIn(user) ? user : undefined;
    yield {
      rule: "address",
      title: "Password in an address",
      at: match.index + match[0].lastIndexOf(`:${value}@`) + 1,
      value,
      ...(name && { name }),
    };
  }
}

/** `curl -u name:password` gives a password that no name announces. */
function* curls(text: string): Generator<Raw> {
  if (!text.includes("curl")) return;
  for (const match of text.matchAll(
    /\bcurl\b(?:[^\n\\]|\\[\s\S]){0,600}?[ \t](?:-u|--user)[ =]?[ \t]*["']?([^\s:"'<>]{0,80}):["']?([^\s"']{3,120})/g,
  )) {
    const [all, user, value] = match as unknown as [string, string, string];
    if (
      isStandIn(value) ||
      (user && isStandIn(user)) ||
      /^\$|[<>{}[\]]|^\(|^(?:pass|password|passwd|pwd|token|secret|key|api[_-]?key)$/i.test(value)
    )
      continue;
    if (value.toLowerCase() === user.toLowerCase()) continue;
    yield {
      rule: "curl-user",
      title: "Password on a command line",
      at: match.index + all.lastIndexOf(value),
      value,
      ...(user && { name: user }),
    };
  }
}

/** A Secret of Kubernetes holds its values in Base64, which hides nothing. */
function* manifests(text: string): Generator<Raw> {
  if (!/kind:\s*["']?secret["']?\s*$/im.test(text)) return;
  let from = 0;
  for (const part of text.split(/^---.*$/m)) {
    const at = text.indexOf(part, from);
    from = at + part.length;
    if (!/^\s*kind:\s*["']?secret["']?\s*$/im.test(part) || !/^\s*apiVersion:\s*["']?v1["']?\s*$/im.test(part))
      continue;
    const block = /^([ \t]*)data:[ \t]*\r?\n((?:(?:[ \t]*#.*|\1[ \t]+.*|[ \t]*)(?:\r?\n|$))+)/m.exec(part);
    if (!block) continue;
    const inside = at + block.index + block[0].length - block[2]!.length;
    for (const line of block[2]!.matchAll(
      /^[ \t]*["']?([\w.-]+)["']?:[ \t]*(?:[>|][+-]?[ \t]*\r?\n[ \t]*)?["']?([A-Za-z0-9+/]{10,}={0,2})/gm,
    )) {
      const [all, name, value] = line as unknown as [string, string, string];
      if (/^(?:user(?:name)?|host|port|database|namespace|ca\.crt|tls\.crt)$/i.test(name)) continue;
      yield {
        rule: "kubernetes-secret",
        title: "Secret of Kubernetes",
        name,
        at: inside + line.index + all.lastIndexOf(value),
        value,
      };
    }
  }
}

function* known(text: string): Generator<Raw> {
  const small = text.toLowerCase();
  for (const { id, title, hints, find, sure } of rules) {
    if (!hints.some((one) => small.includes(one))) continue;
    for (const match of text.matchAll(find)) {
      const value = match[1] ?? match[0];
      if (sure && !sure(value)) continue;
      yield { rule: id, title, at: match.index + match[0].lastIndexOf(value), value };
    }
  }
}

/** Says on a line that what stands there may stay: `hirz:allow`. */
export const allowMark = "hirz:allow";

/** Finds what should not be in a file. Text that is not text, such as a picture, is for the caller to leave out. */
export function scan(text: string, path = ""): Finding[] {
  const found: Raw[] = [...known(text), ...privateKeys(text), ...addresses(text), ...curls(text), ...manifests(text)];
  if (!lockFile.test(path) && !packed.test(path))
    for (const one of named(text, path)) found.push({ ...one, title: titles[one.rule] });
  if (!found.length) return [];
  // What a rule knows by its form comes first, so a named one never hides it.
  const taken: Raw[] = [];
  for (const one of found) {
    const end = one.at + one.value.length;
    const other = taken.find((it) => one.at < it.at + it.value.length && it.at < end);
    if (other) {
      if (one.name && !other.name) other.name = one.name;
    } else taken.push(one);
  }
  taken.sort((a, b) => a.at - b.at);
  const findings: Finding[] = [];
  let line = 1;
  let begin = 0;
  for (const one of taken) {
    for (let next = text.indexOf("\n", begin); next >= 0 && next < one.at; next = text.indexOf("\n", begin)) {
      line++;
      begin = next + 1;
    }
    const end = text.indexOf("\n", one.at);
    if (text.slice(begin, end < 0 ? undefined : end).includes(allowMark)) continue;
    findings.push({ ...one, line, column: one.at - begin + 1 });
  }
  return findings;
}

/** Enough to recognise a secret in a list, and too little to use it. */
export function cover(value: string): string {
  if (value.startsWith("-----")) return `${value.split("\n")[0]!.split("\\n")[0]} …`;
  const shown = value.length >= 32 ? 4 : value.length >= 20 ? 3 : value.length >= 12 ? 2 : 0;
  const head = /^(?:[a-z]{2,8}[-_]){1,2}/i.exec(value)?.[0] ?? "";
  const start = value.length - head.length >= 20 ? head : "";
  return `${start || value.slice(0, shown)}…${shown ? value.slice(-shown) : ""}`;
}
