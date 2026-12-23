import { constants, zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { type FrameKind, frameKinds } from "@hirz/contracts";

/** What happened: when, in which connection of the session, and what. */
export type Taped = { at: number; stream: number; kind: FrameKind; data: Buffer };
const head = 11;

export function pack(frames: Taped[]): Buffer {
  const parts = frames.flatMap(({ at, stream, kind, data }) => {
    const front = Buffer.alloc(head);
    front.writeUInt32BE(at, 0);
    front.writeUInt16BE(stream & 0xffff, 4);
    front[6] = frameKinds.indexOf(kind);
    front.writeUInt32BE(data.length, 7);
    return [front, data];
  });
  // Fast, because it happens every second for everybody who is connected.
  return zstdCompressSync(Buffer.concat(parts), { params: { [constants.ZSTD_c_compressionLevel]: 1 } });
}
export function unpack(packed: Buffer): Taped[] {
  const all = zstdDecompressSync(packed);
  const frames: Taped[] = [];
  for (let at = 0; at < all.length; ) {
    const size = all.readUInt32BE(at + 7);
    frames.push({
      ...{ at: all.readUInt32BE(at), stream: all.readUInt16BE(at + 4), kind: frameKinds[all[at + 6]!]! },
      data: all.subarray(at + head, at + head + size),
    });
    at += head + size;
  }
  return frames;
}

type Save = (
  packed: Buffer,
  about: { bytes: number; commands: number; refused: number; busy: boolean },
) => Promise<void>;
const [often, large, tooMuch] = [500, 512 * 1024, 8 * 1024 * 1024];
/** Kinds that show that somebody is there. */
const alive = new Set<FrameKind>(["open", "in", "command", "request", "refused"]);

/**
 * Takes down what passes and stores it twice a second. Whoever is faster than
 * the database waits. When it cannot be stored, `broken` is called, because
 * nothing may happen that nobody can look at later.
 */
export class Tape {
  #frames: Taped[] = [];
  #size = 0;
  #timer: Timer | undefined;
  #saving: Promise<void> | undefined;
  #waiting: (() => void)[] = [];
  #over = false;
  constructor(
    private readonly startedAt: Date,
    private readonly save: Save,
    private readonly broken: (error: unknown) => void,
  ) {}

  put(stream: number, kind: FrameKind, data: string | Uint8Array): Promise<void> | undefined {
    if (this.#over) return;
    // A copy, because whoever sent it may use that memory again.
    const own = Buffer.from(data as Uint8Array);
    const at = Math.max(0, Date.now() - this.startedAt.getTime());
    this.#frames.push({ at, stream, kind, data: own });
    this.#size += own.length;
    if (this.#size >= large) void this.flush();
    else this.#timer ??= setTimeout(() => void this.flush(), often);
    if (this.#size > tooMuch) return new Promise((done) => this.#waiting.push(done));
  }
  /** Everything until now is stored when this is done. */
  async flush(): Promise<void> {
    while (this.#saving) await this.#saving;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (!this.#frames.length || this.#over) return;
    this.#saving = this.#store().finally(() => {
      this.#saving = undefined;
    });
    await this.#saving;
  }
  async #store() {
    const frames = this.#frames;
    const about = {
      bytes: this.#size,
      commands: frames.filter(({ kind }) => kind === "command" || kind === "request").length,
      refused: frames.filter(({ kind }) => kind === "refused").length,
      busy: frames.some(({ kind }) => alive.has(kind)),
    };
    this.#frames = [];
    this.#size = 0;
    const packed = pack(frames);
    for (let wait = 200; ; wait *= 2)
      try {
        await this.save(packed, about);
        break;
      } catch (error) {
        if (wait < 10_000) {
          await Bun.sleep(wait);
          continue;
        }
        this.#over = true;
        this.broken(error);
        break;
      }
    for (const goOn of this.#waiting.splice(0)) goOn();
  }
}
