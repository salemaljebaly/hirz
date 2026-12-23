import { newKey, open, seal } from "@hirz/crypto";

/** An answer that is written already. Whoever sends it on does not have to look inside. */
export class Ready {
  constructor(
    readonly text: string,
    readonly etag: string,
  ) {}
  value = (): unknown => JSON.parse(this.text);
}

type Held = { sealed: Buffer; etag: string; count: number; until: number };
/**
 * Answers that were given a moment ago, for programs that ask for the same
 * again and again. The name of one holds everything that it depends on, so a
 * change of anything gives another name and the old answer is never found.
 *
 * They lie sealed under a key that only this process has and never writes down.
 */
export class Answers {
  readonly #key = newKey();
  readonly #held = new Map<string, Held>();
  #size = 0;
  constructor(
    readonly most = 64 * 1024 * 1024,
    /** As long as an opened key stays in memory, so taking the root key away works as fast as before. */
    readonly keep = 5 * 60_000,
  ) {}
  get(name: string): { answer: Ready; count: number } | undefined {
    const held = this.#held.get(name);
    if (!held) return;
    if (held.until < Date.now()) return this.#drop(name, held);
    const text = open(this.#key, held.sealed, { answer: name }).toString("utf8");
    return { answer: new Ready(text, held.etag), count: held.count };
  }
  set(name: string, { text, etag }: Ready, count: number) {
    const before = this.#held.get(name);
    if (before) this.#drop(name, before);
    const sealed = seal(this.#key, 1, text, { answer: name });
    if (sealed.length > this.most / 16) return;
    this.#held.set(name, { sealed, etag, count, until: Date.now() + this.keep });
    this.#size += sealed.length;
    // The oldest ones go first.
    for (const [other, held] of this.#held) {
      if (this.#size <= this.most && held.until > Date.now()) break;
      this.#drop(other, held);
    }
  }
  #drop(name: string, { sealed }: Held): undefined {
    this.#held.delete(name);
    this.#size -= sealed.length;
  }
}
