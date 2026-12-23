import { Duplex } from "node:stream";

/** How much may be on its way before the other side has said that it took it. */
const window = 1024 * 1024;
const piece = 60_000;
type Out = { send(data: string | Uint8Array<ArrayBuffer>): unknown; close(): unknown };

/**
 * A connection inside a web socket. Bytes are binary messages. A web socket
 * cannot be told to wait, so each side says how much it has taken, and nobody
 * sends more than one window ahead.
 */
export class SocketStream extends Duplex {
  #room = window;
  #goOn: (() => void) | undefined;
  #held = 0;
  constructor(readonly out: Out) {
    super();
  }
  /** Bytes that came. */
  arrive(part: Uint8Array) {
    this.#held += part.length;
    if (this.push(Buffer.from(part))) this.#say();
  }
  /** The other side has read so many. */
  took(count: number) {
    this.#room += count;
    const goOn = this.#goOn;
    this.#goOn = undefined;
    goOn?.();
  }
  /** The other side is gone. */
  over() {
    this.push(null);
    if (this.writableEnded) this.destroy();
    else this.end(() => this.destroy());
  }
  #say() {
    if (!this.#held) return;
    this.out.send(JSON.stringify({ took: this.#held }));
    this.#held = 0;
  }
  override _read() {
    this.#say();
  }
  override _write(part: Buffer, _: BufferEncoding, done: (error?: Error | null) => void) {
    const next = (at: number) => {
      if (at >= part.length) {
        done();
        return;
      }
      if (this.#room <= 0) {
        this.#goOn = () => next(at);
        return;
      }
      const now = part.subarray(at, at + Math.min(piece, this.#room));
      this.#room -= now.length;
      this.out.send(new Uint8Array(now));
      next(at + now.length);
    };
    next(0);
  }
  override _final(done: () => void) {
    this.out.close();
    done();
  }
  override _destroy(error: Error | null, done: (error: Error | null) => void) {
    this.out.close();
    done(error);
  }
}
