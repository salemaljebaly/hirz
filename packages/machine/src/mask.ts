const stars = "***";
/** Words that stand in every log. Hiding them would only make it unreadable. */
const common =
  /^(true|false|null|none|undefined|localhost|production|staging|development|test|debug|info|warn|error)$/i;

/** The texts to hide for one value: itself, each of its lines, and the forms that programs like to print. */
function forms(value: string) {
  const bytes = Buffer.from(value);
  const padded = bytes.toString("base64");
  const base64 = padded.replace(/=+$/, "");
  return [
    value,
    value.trim(),
    ...value.split(/\r?\n/).map((line) => line.trim()),
    JSON.stringify(value).slice(1, -1),
    encodeURIComponent(value),
    padded,
    base64,
    base64.replaceAll("+", "-").replaceAll("/", "_"),
  ];
}
const long = (text: string) => text.length >= 4 && !common.test(text);

/** What a log must not show, and the names of the secrets that are too short or too common to be hidden in one. */
export function hidden(values: Record<string, string>) {
  const texts = new Set<string>();
  const shown: string[] = [];
  for (const [name, value] of Object.entries(values)) {
    if (!value) continue;
    if (!long(value)) {
      shown.push(name);
      continue;
    }
    for (const text of forms(value)) if (long(text)) texts.add(text);
  }
  return { texts: [...texts], shown };
}

/**
 * Hides texts in a stream, also when one arrives in pieces. What could be the
 * beginning of one is held back until the rest of it is there.
 */
export function masker(texts: string[]) {
  // One character for each byte, so any output passes through as it is.
  const needles = texts.map((text) => Buffer.from(text).toString("latin1"));
  const longest = Math.max(0, ...needles.map((needle) => needle.length));
  const starts = new Set(needles.map((needle) => needle[0]));
  let held = "";

  /** The first place from which on the text could be the beginning of a needle. */
  const open = (text: string) => {
    for (let i = Math.max(0, text.length - longest + 1); i < text.length; i++) {
      if (!starts.has(text[i])) continue;
      const rest = text.slice(i);
      if (needles.some((needle) => needle.length > rest.length && needle.startsWith(rest))) return i;
    }
    return text.length;
  };
  const step = (text: string, end: boolean) => {
    const found: [from: number, to: number][] = [];
    for (const needle of needles)
      for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1))
        found.push([at, at + needle.length]);
    found.sort(([a], [b]) => a - b);
    // Where two overlap they are one, else the end of the second would be left over.
    const spans: [from: number, to: number][] = [];
    for (const [from, to] of found) {
      const last = spans.at(-1);
      if (last && from < last[1]) last[1] = Math.max(last[1], to);
      else spans.push([from, to]);
    }
    let until = end ? text.length : open(text);
    for (const [from, to] of spans) if (from < until && to > until) until = from;
    let out = "";
    let at = 0;
    for (const [from, to] of spans) {
      if (to > until) break;
      out += text.slice(at, from) + stars;
      at = to;
    }
    held = text.slice(until);
    return Buffer.from(out + text.slice(at, until), "latin1");
  };
  return {
    write: (part: Uint8Array) => step(held + Buffer.from(part).toString("latin1"), false),
    end: () => step(held, true),
  };
}

/** Copies a stream with the texts hidden. */
export async function copyHidden(from: ReadableStream<Uint8Array>, texts: string[], to: (part: Uint8Array) => unknown) {
  const mask = masker(texts);
  for await (const part of from as unknown as AsyncIterable<Uint8Array>) {
    const out = mask.write(part);
    if (out.length) await to(out);
  }
  await to(mask.end());
}

/** Names out of a list such as `A, B C` that no secret answers to, or only an empty one. */
export const missing = (wanted: string, values: Record<string, string>) =>
  wanted.split(/[\s,]+/).filter((name) => name && !values[name]);

/**
 * Names that change how a program is loaded. Whoever may write secrets could
 * run code on a computer with them, so they are left out unless asked for.
 */
export const isLoader = (name: string) =>
  /^(LD_(PRELOAD|LIBRARY_PATH|AUDIT)|DYLD_.*|NODE_OPTIONS|BUN_OPTIONS|BASH_ENV|ENV|PATH|IFS|SHELLOPTS|PYTHON(STARTUP|PATH|HOME)|PERL5(OPT|LIB)|RUBY(OPT|LIB)|(JAVA|JDK_JAVA)_(TOOL_)?OPTIONS|GIT_SSH(_COMMAND)?|GIT_EXTERNAL_DIFF|HIRZ_.*)$/.test(
    name,
  );
