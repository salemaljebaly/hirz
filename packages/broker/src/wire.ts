import { connect, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { connect as connectTls, rootCertificates } from "node:tls";
import type { OpenService } from "@hirz/contracts";
import type { Work } from "./proxy";

export type Far = NonNullable<OpenService["socket"]>;

/** Reads pieces of an exact size out of a stream, and gives the stream back afterwards with whatever is left. */
export class Pieces {
  #held = Buffer.alloc(0);
  #error: Error | undefined;
  #wake: () => void = () => {};
  readonly #data = (part: Buffer) => {
    this.#held = Buffer.concat([this.#held, part]);
    this.#wake();
  };
  readonly #end = () => {
    this.#error ??= new Error("The other side hung up.");
    this.#wake();
  };
  constructor(readonly socket: Duplex) {
    socket.on("data", this.#data);
    socket.once("close", this.#end);
    socket.once("end", this.#end);
    socket.resume();
  }
  async take(size: number): Promise<Buffer> {
    if (size < 0 || size > 16 * 1024 * 1024) throw new Error("A message has a wrong length.");
    while (this.#held.length < size) {
      if (this.#error) throw this.#error;
      await new Promise<void>((done) => {
        this.#wake = done;
      });
    }
    const piece = this.#held.subarray(0, size);
    this.#held = this.#held.subarray(size);
    return piece;
  }
  async line(): Promise<string> {
    for (let text = ""; ; ) {
      text += (await this.take(1)).toString("latin1");
      if (text.endsWith("\r\n")) return text.slice(0, -2);
    }
  }
  /** Nothing is read here any more. */
  free(): Buffer {
    this.socket.off("data", this.#data);
    this.socket.off("close", this.#end);
    this.socket.off("end", this.#end);
    this.socket.pause();
    const rest = this.#held;
    this.#held = Buffer.alloc(0);
    return rest;
  }
}

export async function reach(proxy: Work, { host, port }: Far): Promise<Socket> {
  const address = await proxy.address({ host, port });
  const socket = connect({ host: address, port, noDelay: true });
  await new Promise<void>((done, fail) => {
    const timer = setTimeout(() => {
      socket.destroy();
      fail(new Error(`${host}:${port} does not answer.`));
    }, 10_000);
    socket.once("error", (error) => {
      clearTimeout(timer);
      fail(new Error(`${host}:${port} cannot be reached: ${error.message}`));
    });
    socket.once("connect", () => {
      clearTimeout(timer);
      done();
    });
  });
  socket.on("error", () => socket.destroy());
  return socket;
}
/** The authorities that count for a place: the one that was named for it, or else the public ones. Undefined leaves it to the system. */
export function trusted({ options: { trust = [] } }: Work, own: string | null): string[] | undefined {
  if (own) return [own, ...trust];
  return trust.length ? [...rootCertificates, ...trust] : undefined;
}
/** The same connection, encrypted from here on. */
export async function encrypt(proxy: Work, socket: Socket, { host, ca }: Far): Promise<Socket> {
  const authorities = trusted(proxy, ca);
  const own = connectTls({ socket, servername: host, ...(authorities && { ca: authorities }) });
  await new Promise<void>((done, fail) => {
    own.once("secureConnect", done);
    own.once("error", (error) => fail(new Error(`${host} cannot be trusted: ${error.message}`)));
  });
  own.on("error", () => own.destroy());
  return own;
}
