import type { Socket } from "node:net";
import { environment } from "@hirz/config";
import { Handshake, type KeyPair, type Transport } from "./noise";

/** Why a connection through a gateway did not come about. */
export class TunnelError extends Error {
  override name = "TunnelError";
  constructor(
    /** `away`: no gateway answered. `refused`: its own rules say no. `unreachable`: it cannot get there either. */
    readonly code: "away" | "refused" | "unreachable",
    message: string,
  ) {
    super(message);
  }
}
const away = () => new TunnelError("away", "The gateway does not answer.");

export const kinds = { open: 1, fine: 2, no: 3, data: 4, took: 5, end: 6 } as const;
type Kind = (typeof kinds)[keyof typeof kinds];
type Frame = { kind: number; body: Buffer };
const prologue = Buffer.from("hirz/gateway/1");
/** The largest piece of data in one message, and how much may be under way before the other side says it took it. */
const piece = 60_000;
const underWay = 1024 * 1024;

/** One web socket to a relay, whose messages wait until somebody reads them. */
export class Wire {
  #waiting: Buffer[] = [];
  #wake: (() => void) | undefined;
  #take: ((message: Buffer) => void) | undefined;
  closed = false;
  onClose: () => void = () => {};
  private constructor(readonly socket: WebSocket) {
    socket.binaryType = "arraybuffer";
    socket.onmessage = ({ data }) => {
      const message = typeof data === "string" ? Buffer.from(data) : Buffer.from(data as ArrayBuffer);
      if (this.#take) this.#take(message);
      else this.#waiting.push(message);
      this.#wake?.();
    };
    socket.onclose = () => {
      this.closed = true;
      this.#wake?.();
      this.onClose();
    };
  }
  static async open(relay: string, path: string, headers: Record<string, string>, seconds = 5): Promise<Wire> {
    const url = new URL(`/v1/relay/${path}`, relay);
    url.protocol = url.protocol.replace("http", "ws");
    const { HTTPS_PROXY: proxy, NO_PROXY: direct = "" } = environment();
    const near = direct
      .split(",")
      .some((name) => name.trim() && url.hostname.endsWith(name.trim().replace(/^\*?\./, "")));
    const socket = new WebSocket(url, {
      headers,
      ...(proxy && url.protocol === "wss:" && !near && { proxy }),
    } as unknown as string);
    const wire = new Wire(socket);
    await new Promise<void>((done, fail) => {
      const timer = setTimeout(() => {
        socket.close();
        fail(away());
      }, seconds * 1000);
      const over = () => {
        clearTimeout(timer);
        fail(away());
      };
      socket.onopen = () => {
        clearTimeout(timer);
        done();
      };
      socket.onerror = over;
      wire.onClose = over;
    });
    wire.onClose = () => {};
    return wire;
  }
  async next(seconds: number): Promise<Buffer> {
    const end = Date.now() + seconds * 1000;
    while (!this.#waiting.length) {
      if (this.closed || Date.now() >= end) throw away();
      await new Promise<void>((done) => {
        const timer = setTimeout(done, end - Date.now());
        this.#wake = () => {
          clearTimeout(timer);
          done();
        };
      });
      this.#wake = undefined;
    }
    return this.#waiting.shift()!;
  }
  /** From here on every message goes there as it comes. */
  each(take: (message: Buffer) => void) {
    for (const message of this.#waiting.splice(0)) take(message);
    this.#take = take;
  }
  send(message: Buffer) {
    if (!this.closed) this.socket.send(message as unknown as ArrayBuffer);
  }
  close() {
    this.socket.close();
  }
}

/** Two sides that know each other, over a wire that belongs to somebody else. */
export class Line {
  constructor(
    readonly wire: Wire,
    private readonly transport: Transport,
  ) {}
  static async ask(wire: Wire, me: KeyPair, other: Buffer, seconds: number) {
    const shake = new Handshake(true, me, other, { prologue });
    wire.send(shake.write());
    shake.read(await wire.next(seconds));
    return new Line(wire, shake.finish());
  }
  static async answer(wire: Wire, me: KeyPair, other: Buffer, seconds: number) {
    const shake = new Handshake(false, me, other, { prologue });
    shake.read(await wire.next(seconds));
    wire.send(shake.write());
    return new Line(wire, shake.finish());
  }
  send(kind: Kind, body: Uint8Array = Buffer.alloc(0)) {
    this.wire.send(this.transport.seal(Buffer.concat([Buffer.of(kind), body])));
  }
  #read(message: Buffer): Frame {
    const text = this.transport.open(message);
    return { kind: text[0]!, body: text.subarray(1) };
  }
  next = async (seconds: number) => this.#read(await this.wire.next(seconds));

  /**
   * Everything that the socket says goes over, and everything that comes goes
   * to the socket. Whoever reads slowly slows down the other end, so nobody in
   * between has to keep much.
   */
  carry(socket: Socket) {
    const { wire } = this;
    let [sent, taken, untold] = [0, 0, 0];
    let [saidEnd, heardEnd] = [false, false];
    const over = () => {
      if (saidEnd && heardEnd) wire.close();
    };
    // Not a quiet end: that would look as if the other side had finished, and what was cut off as if it were all.
    const stop = () => {
      wire.close();
      socket.resetAndDestroy();
    };
    socket.on("data", (data: Buffer) => {
      for (let at = 0; at < data.length; at += piece) this.send(kinds.data, data.subarray(at, at + piece));
      sent += data.length;
      if (sent - taken > underWay) socket.pause();
    });
    socket.on("end", () => {
      if (!wire.closed) this.send(kinds.end);
      saidEnd = true;
      over();
    });
    socket.on("error", stop);
    socket.on("close", () => {
      if (!(saidEnd && heardEnd)) stop();
    });
    wire.onClose = () => {
      if (!(saidEnd && heardEnd)) socket.resetAndDestroy();
    };
    const tell = (bytes: number) => {
      untold += bytes;
      if (untold < underWay / 4) return;
      const body = Buffer.alloc(4);
      body.writeUInt32BE(untold);
      untold = 0;
      this.send(kinds.took, body);
    };
    wire.each((message) => {
      let frame: Frame;
      try {
        frame = this.#read(message);
      } catch {
        return stop();
      }
      const { kind, body } = frame;
      if (kind === kinds.data) socket.write(body, () => tell(body.length));
      else if (kind === kinds.took) {
        taken += body.readUInt32BE();
        if (sent - taken <= underWay) socket.resume();
      } else if (kind === kinds.end) {
        heardEnd = true;
        socket.end(over);
      }
    });
    if (wire.closed) return stop();
    socket.resume();
  }
}
