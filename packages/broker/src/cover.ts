import { Transform } from "node:stream";

/** A text that is this long is taken for the beginning of a value, and not for chance. */
const telling = 8;

/** The value in every form in which another program is likely to write it down. */
function forms(value: string): string[] {
  const bytes = Buffer.from(value);
  const found = [
    value,
    encodeURIComponent(value),
    JSON.stringify(value).slice(1, -1),
    bytes.toString("hex"),
    bytes.toString("hex").toUpperCase(),
  ];
  // Inside a longer text base64 looks different, depending on how many bytes come before. What does not depend on the neighbours is left.
  for (const before of [0, 1, 2]) {
    const text = Buffer.concat([Buffer.alloc(before), bytes])
      .toString("base64")
      .replace(/=+$/, "");
    const from = [0, 2, 3][before]!;
    const whole = (before + bytes.length) % 3 === 0;
    const part = text.slice(from, whole ? undefined : -1);
    found.push(part, part.replaceAll("+", "-").replaceAll("/", "_"));
  }
  return found;
}

/** A terminal changes the ends of lines, and one line of a key is worth covering too. */
const lines = (value: string) =>
  value.includes("\n") ? value.split(/\r?\n/).filter((line) => line.length >= 16 && !line.startsWith("-----")) : [];

/**
 * Puts stars over values in whatever passes, also when one arrives in pieces.
 * The length stays the same, so lengths that were announced stay true. What
 * could be the beginning of a value waits for the rest of it.
 */
export class Cover {
  readonly #needles: string[];
  readonly #longest: number;
  readonly #starts: Set<string>;
  /** The end of what was seen, and how much of it has left already. */
  #seen = "";
  #out = 0;

  constructor(values: string[]) {
    const texts = values.filter((value) => value.length >= 4).flatMap((value) => [...forms(value), ...lines(value)]);
    this.#needles = [...new Set(texts)]
      .filter((text) => text.length >= 4)
      // One character for each byte, so anything passes through as it is.
      .map((text) => Buffer.from(text).toString("latin1"));
    this.#longest = Math.max(0, ...this.#needles.map((needle) => needle.length));
    this.#starts = new Set(this.#needles.map((needle) => needle[0]!));
  }
  get empty() {
    return !this.#needles.length;
  }
  get waits() {
    return this.#seen.length > this.#out;
  }

  /** The first place from which on the text could be the beginning of a value. */
  #open(text: string): number {
    for (let i = Math.max(0, text.length - this.#longest + 1); i < text.length; i++) {
      if (!this.#starts.has(text[i]!)) continue;
      const rest = text.slice(i);
      if (this.#needles.some((needle) => needle.length > rest.length && needle.startsWith(rest))) return i;
    }
    return text.length;
  }
  #let(text: string, until: number): Buffer {
    const from = Math.min(this.#out, until);
    let out = text.slice(from, until);
    for (const needle of this.#needles)
      for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) {
        const [start, end] = [Math.max(at, from) - from, Math.min(at + needle.length, until) - from];
        if (end > start) out = out.slice(0, start) + "*".repeat(end - start) + out.slice(end);
      }
    const keep = Math.min(until, Math.max(0, text.length - this.#longest + 1));
    this.#seen = text.slice(keep);
    this.#out = Math.max(this.#out, until) - keep;
    return Buffer.from(out, "latin1");
  }
  write(part: Uint8Array): Buffer {
    if (this.empty) return Buffer.from(part);
    const text = this.#seen + Buffer.from(part).toString("latin1");
    return this.#let(text, Math.max(this.#out, this.#open(text)));
  }
  /**
   * Nothing more came for a moment. A few letters that only happen to look
   * like the beginning of a value go on, or both sides would wait forever.
   */
  rest(): Buffer {
    const text = this.#seen;
    return text.length - this.#open(text) >= telling ? Buffer.alloc(0) : this.#let(text, text.length);
  }
  end(): Buffer {
    return this.#let(this.#seen, this.#seen.length);
  }
}

/** The same as a step in a stream. */
export function covering(values: string[], quiet = 30): Transform {
  const cover = new Cover(values);
  let timer: Timer | undefined;
  return new Transform({
    transform(part, _, next) {
      clearTimeout(timer);
      const out = cover.write(part);
      if (cover.waits)
        timer = setTimeout(() => {
          const late = cover.rest();
          if (late.length) this.push(late);
        }, quiet);
      next(null, out.length ? out : undefined);
    },
    flush(done) {
      clearTimeout(timer);
      done(null, cover.end());
    },
    destroy(error, done) {
      clearTimeout(timer);
      done(error);
    },
  });
}
export const coverText = (values: string[]) => (text: string) => {
  const cover = new Cover(values);
  return cover.empty ? text : Buffer.concat([cover.write(Buffer.from(text)), cover.end()]).toString();
};
