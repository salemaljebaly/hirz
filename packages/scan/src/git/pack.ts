import { inflateSync } from "node:zlib";

/** Something in a pack that no healthy repository sends. */
export class PackProblem extends Error {
  override name = "PackProblem";
}
export const kinds = { commit: 1, tree: 2, blob: 3, tag: 4 } as const;
const names = ["", "commit", "tree", "blob", "tag"];
const [byOffset, byName] = [6, 7];

/** One object may be this large. Hosts are asked to leave out files over 5 MB, so only a history without that is refused. */
const mostBytes = 256 * 2 ** 20;
/** What a chain of changes builds on is kept, up to this much, because the next object often builds on it too. */
const keptBytes = 96 * 2 ** 20;

/** Lets other work of the process go on, once in a while, and ends when the time is up. */
export function breaks(signal?: AbortSignal, ms = 30) {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < ms) return;
    await new Promise((go) => setImmediate(go));
    signal?.throwIfAborted();
    since = performance.now();
  };
}

/** Puts a file together from the one before it and what changed. */
function apply(base: Buffer, delta: Buffer): Buffer {
  let at = 0;
  const length = () => {
    let [value, scale, byte] = [0, 1, 0];
    do {
      byte = delta[at++]!;
      value += (byte & 127) * scale;
      scale *= 128;
    } while (byte & 128);
    return value;
  };
  if (length() !== base.length) throw new PackProblem("A change does not fit what it changes.");
  const size = length();
  if (size > mostBytes) throw new PackProblem("One file is too large.");
  const out = Buffer.allocUnsafe(size);
  let end = 0;
  while (at < delta.length) {
    const code = delta[at++]!;
    if (code & 128) {
      let [from, count] = [0, 0];
      for (let i = 0; i < 4; i++) if (code & (1 << i)) from += delta[at++]! * 256 ** i;
      for (let i = 0; i < 3; i++) if (code & (16 << i)) count += delta[at++]! * 256 ** i;
      count ||= 65_536;
      if (from + count > base.length || end + count > size) throw new PackProblem("A change points past the end.");
      out.set(base.subarray(from, from + count), end);
      end += count;
    } else {
      if (!code || end + code > size || at + code > delta.length)
        throw new PackProblem("A change points past the end.");
      out.set(delta.subarray(at, at + code), end);
      at += code;
      end += code;
    }
  }
  if (end !== size) throw new PackProblem("A change ends too early.");
  return out;
}

/**
 * The objects of a git repository as they come over the wire, in one file. It
 * says for each what it is and gives its content. Facts about objects lie in
 * plain arrays, because a history can have millions of them.
 */
export class Pack {
  readonly count: number;
  readonly #bytes: Buffer;
  /** Where the packed content begins. */
  readonly #at: Float64Array;
  /** Where the object itself begins. Others name it by that. */
  readonly #begin: Float64Array;
  readonly #size: Float64Array;
  readonly #kind: Uint8Array;
  /** The object that this one is a change of, or -1. */
  readonly #base: Int32Array;
  readonly #hashes: Buffer;
  /** From the first bytes of a name to its object plus one. */
  readonly #table: Int32Array;
  readonly #kept = new Map<number, Buffer>();
  #keptSize = 0;

  private constructor(bytes: Uint8Array) {
    const all = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (all.length < 32 || all.toString("latin1", 0, 4) !== "PACK" || ![2, 3].includes(all.readUInt32BE(4)))
      throw new PackProblem("This is no pack of git.");
    const own = all.subarray(0, -20);
    if (!new Bun.CryptoHasher("sha1").update(own).digest().equals(all.subarray(-20)))
      throw new PackProblem("The pack did not arrive whole.");
    this.#bytes = own;
    this.count = all.readUInt32BE(8);
    // Every object takes at least nine bytes, so nobody makes us reserve more than they sent.
    if (this.count * 9 > own.length) throw new PackProblem("The pack says that it holds more than it does.");
    this.#at = new Float64Array(this.count);
    this.#begin = new Float64Array(this.count);
    this.#size = new Float64Array(this.count);
    this.#kind = new Uint8Array(this.count);
    this.#base = new Int32Array(this.count).fill(-1);
    this.#hashes = Buffer.alloc(this.count * 20);
    this.#table = new Int32Array(2 ** Math.ceil(Math.log2(this.count * 2 + 2)));
  }

  /** Reads through it once, so that every object is known by its name. */
  static async open(bytes: Uint8Array, signal?: AbortSignal): Promise<Pack> {
    const pack = new Pack(bytes);
    const pause = breaks(signal);
    const later = new Map<number, Buffer>();
    let at = 12;
    for (let one = 0; one < pack.count; one++) {
      at = pack.#head(one, at, later);
      if (!later.size) pack.#name(one);
      await pause();
    }
    if (!later.size) return pack;
    // Some name what they build on, and that may stand anywhere. Those that build on nothing come first.
    const open = new Set<number>();
    for (let one = 0; one < pack.count; one++) if (!pack.#named(one)) open.add(one);
    for (let before = -1; open.size && open.size !== before; ) {
      before = open.size;
      for (const one of open) {
        const base = later.get(one);
        if (base) {
          const found = pack.find(base);
          if (found === undefined) continue;
          pack.#base[one] = found;
          later.delete(one);
        }
        const under = pack.#base[one]!;
        if (under >= 0 && open.has(under)) continue;
        pack.#name(one);
        open.delete(one);
        await pause();
      }
    }
    if (open.size) throw new PackProblem("The pack builds on something that it does not hold.");
    return pack;
  }

  #head(one: number, begin: number, later: Map<number, Buffer>): number {
    const bytes = this.#bytes;
    let at = begin;
    let byte = bytes[at++]!;
    const kind = (byte >> 4) & 7;
    let [size, scale] = [byte & 15, 16];
    while (byte & 128) {
      byte = bytes[at++]!;
      size += (byte & 127) * scale;
      scale *= 128;
    }
    if (kind === byOffset) {
      byte = bytes[at++]!;
      let back = byte & 127;
      while (byte & 128) {
        byte = bytes[at++]!;
        back = (back + 1) * 128 + (byte & 127);
      }
      this.#base[one] = this.#beginsAt(begin - back, one);
    } else if (kind === byName) {
      later.set(one, bytes.subarray(at, at + 20));
      at += 20;
    } else if (!names[kind]) throw new PackProblem("There is something in it that git does not know.");
    this.#begin[one] = begin;
    this.#at[one] = at;
    this.#size[one] = size;
    this.#kind[one] = kind;
    const { content, taken } = this.#unpack(one);
    this.#keep(one, content);
    return at + taken;
  }
  #beginsAt(offset: number, before: number): number {
    let [low, high] = [0, before - 1];
    while (low <= high) {
      const middle = (low + high) >> 1;
      const here = this.#begin[middle]!;
      if (here === offset) return middle;
      if (here < offset) low = middle + 1;
      else high = middle - 1;
    }
    throw new PackProblem("A change builds on something that is not there.");
  }
  #unpack(one: number): { content: Buffer; taken: number } {
    const size = this.#size[one]!;
    if (size > mostBytes) throw new PackProblem("One file is too large.");
    try {
      const { buffer, engine } = inflateSync(this.#bytes.subarray(this.#at[one]!), {
        info: true,
        maxOutputLength: Math.max(size, 1),
      }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
      if (buffer.length !== size) throw new PackProblem("An object is shorter than it says.");
      return { content: buffer, taken: engine.bytesWritten };
    } catch (error) {
      if (error instanceof PackProblem) throw error;
      throw new PackProblem("An object cannot be unpacked.");
    }
  }

  /** What was unpacked last, as it lies in the pack: whole, or as a change. */
  #fresh: { one: number; content: Buffer } | undefined;
  #keep(one: number, content: Buffer) {
    this.#fresh = { one, content };
  }
  #raw(one: number) {
    return this.#fresh?.one === one ? this.#fresh.content : this.#unpack(one).content;
  }
  #store(one: number, content: Buffer) {
    if (content.length > keptBytes / 8) return;
    this.#kept.set(one, content);
    this.#keptSize += content.length;
    for (const [old, { length }] of this.#kept) {
      if (this.#keptSize <= keptBytes) break;
      this.#kept.delete(old);
      this.#keptSize -= length;
    }
  }

  /** The whole content of one object. */
  read(one: number): Buffer {
    const chain: number[] = [];
    let content: Buffer | undefined;
    for (let at = one; ; at = this.#base[at]!) {
      content = this.#kept.get(at);
      if (content) {
        // It was useful again, so it goes to the end of those that are thrown away.
        this.#kept.delete(at);
        this.#kept.set(at, content);
        break;
      }
      if (this.#base[at]! < 0) {
        content = this.#raw(at);
        this.#store(at, content);
        break;
      }
      chain.push(at);
      if (chain.length > this.count) throw new PackProblem("Its changes go round in a circle.");
    }
    for (const at of chain.reverse()) {
      content = apply(content, this.#raw(at));
      this.#store(at, content);
    }
    return content;
  }
  /** A change is of the same kind as what it changes. */
  kind(one: number): number {
    let at = one;
    while (this.#base[at]! >= 0) at = this.#base[at]!;
    return this.#kind[at]!;
  }

  #name(one: number) {
    const content = this.read(one);
    const hash = new Bun.CryptoHasher("sha1").update(`${names[this.kind(one)]} ${content.length}\0`).update(content);
    hash.digest().copy(this.#hashes, one * 20);
    const mask = this.#table.length - 1;
    let slot = this.#hashes.readUInt32BE(one * 20) & mask;
    while (this.#table[slot]) slot = (slot + 1) & mask;
    this.#table[slot] = one + 1;
  }
  #named(one: number) {
    return this.#hashes.subarray(one * 20, one * 20 + 20).some((byte) => byte);
  }
  hash(one: number): string {
    return this.#hashes.toString("hex", one * 20, one * 20 + 20);
  }
  /** Which object has this name, if it is here at all. */
  find(name: string | Uint8Array): number | undefined {
    const hash = typeof name === "string" ? Buffer.from(name, "hex") : Buffer.from(name);
    if (hash.length !== 20) return;
    const mask = this.#table.length - 1;
    for (let slot = hash.readUInt32BE(0) & mask; this.#table[slot]; slot = (slot + 1) & mask) {
      const one = this.#table[slot]! - 1;
      if (this.#hashes.compare(hash, 0, 20, one * 20, one * 20 + 20) === 0) return one;
    }
  }
}
