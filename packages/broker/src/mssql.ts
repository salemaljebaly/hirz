import type { Socket } from "node:net";
import { Duplex } from "node:stream";
import type { Work } from "./proxy";
import { encrypt, type Far, Pieces, reach } from "./wire";

/** What a packet of TDS is about. */
export const kinds = { batch: 1, procedure: 3, answer: 4, login: 16, before: 18 };
const mostInOne = 4096;
/** One message, in as many packets as it needs. */
export function packets(kind: number, body: Buffer, size = mostInOne): Buffer {
  const out: Buffer[] = [];
  for (let at = 0, number = 1; at === 0 || at < body.length; at += size - 8, number++) {
    const part = body.subarray(at, at + size - 8);
    const head = Buffer.alloc(8);
    head[0] = kind;
    head[1] = at + size - 8 >= body.length ? 1 : 0;
    head.writeUInt16BE(part.length + 8, 2);
    head[6] = number & 0xff;
    out.push(head, part);
  }
  return Buffer.concat(out);
}
async function next(from: Pieces): Promise<{ kind: number; body: Buffer }> {
  const parts: Buffer[] = [];
  for (;;) {
    const head = await from.take(8);
    parts.push(await from.take(head.readUInt16BE(2) - 8));
    if (head[1]! & 1) return { kind: head[0]!, body: Buffer.concat(parts) };
  }
}

const wishes = { off: 0, on: 1, never: 2 };
/** The first message: a version, and whether to encrypt. */
function before(encryption: number): Buffer {
  const options = [
    { name: 0, value: Buffer.from([16, 0, 0, 0, 0, 0]) },
    { name: 1, value: Buffer.of(encryption) },
    { name: 2, value: Buffer.of(0) },
    { name: 3, value: Buffer.alloc(4) },
    { name: 4, value: Buffer.of(0) },
  ];
  let at = options.length * 5 + 1;
  const table = options.map(({ name, value }) => {
    const row = Buffer.alloc(5);
    row[0] = name;
    row.writeUInt16BE(at, 1);
    row.writeUInt16BE(value.length, 3);
    at += value.length;
    return row;
  });
  return Buffer.concat([...table, Buffer.of(0xff), ...options.map(({ value }) => value)]);
}
function encryptionIn(body: Buffer): number {
  for (let at = 0; body[at] !== 0xff && at + 5 <= body.length; at += 5)
    if (body[at] === 1) return body[body.readUInt16BE(at + 1)] ?? wishes.never;
  return wishes.never;
}

/** While both sides agree on keys, each piece of that is inside a packet. Afterwards it is a plain connection. */
class Wrapped extends Duplex {
  #held: Buffer = Buffer.alloc(0);
  open = false;
  constructor(readonly socket: Socket) {
    super();
    socket.on("data", (part: Buffer) => this.#take(part));
    socket.once("close", () => this.destroy());
    socket.on("error", (error) => this.destroy(error));
  }
  #take(part: Buffer) {
    if (this.open) {
      if (!this.push(part)) this.socket.pause();
      return;
    }
    this.#held = Buffer.concat([this.#held, part]);
    while (this.#held.length >= 8) {
      const size = this.#held.readUInt16BE(2);
      if (this.#held.length < size) return;
      this.push(this.#held.subarray(8, size));
      this.#held = this.#held.subarray(size);
    }
  }
  override _read() {
    this.socket.resume();
  }
  override _write(part: Buffer, _: BufferEncoding, done: (error?: Error | null) => void) {
    this.socket.write(this.open ? part : packets(kinds.before, part), done);
  }
  override _final(done: () => void) {
    this.socket.end(done);
  }
  override _destroy(error: Error | null, done: (error: Error | null) => void) {
    this.socket.destroy();
    done(error);
  }
}

const utf16 = (text: string) => Buffer.from(text, "utf16le");
/** How the protocol writes a password down. It hides nothing, which is why the connection is encrypted. */
const scrambled = (password: string) =>
  Buffer.from(utf16(password).map((byte) => (((byte & 0x0f) << 4) | (byte >> 4)) ^ 0xa5));
/** The sign-in of the client with another name, another password and another database in it. */
function signInAs(theirs: Buffer, { username, password, database }: Far): Buffer {
  const head = Buffer.from(theirs.subarray(0, 36));
  // It asks for no other way to sign in, and for nothing that comes after the known fields.
  head[25] = head[25]! & ~0x80;
  head[27] = head[27]! & ~0x10;
  const textAt = (at: number) => {
    const from = theirs.readUInt16LE(at);
    return theirs.subarray(from, from + theirs.readUInt16LE(at + 2) * 2);
  };
  const none = Buffer.alloc(0);
  const texts = [
    ...[textAt(36), utf16(username), scrambled(password ?? "")],
    ...[textAt(48), textAt(52), none, textAt(60), textAt(64), utf16(database)],
  ];
  const table = Buffer.alloc(58);
  let at = 94;
  let row = 0;
  const point = (size: number, count: number) => {
    table.writeUInt16LE(at, row);
    table.writeUInt16LE(count, row + 2);
    at += size;
    row += 4;
  };
  for (const text of texts) point(text.length, text.length / 2);
  theirs.copy(table, row, 72, 78);
  row += 6;
  for (let i = 0; i < 3; i++) point(0, 0);
  const all = Buffer.concat([head, table, ...texts]);
  all.writeUInt32LE(all.length, 0);
  return all;
}

/**
 * The client is on this side without encryption, because it speaks to a door
 * on its own machine. To the real server everything is encrypted.
 */
export async function mssql(proxy: Work, near: Duplex, to: Far, ready: () => Promise<void>) {
  const from = new Pieces(near);
  if ((await next(from)).kind !== kinds.before)
    throw new Error("This client begins with TLS. Set Encrypt=no, because this door is on your own machine.");
  near.write(packets(kinds.answer, before(wishes.never)));
  const login = await next(from);
  if (login.kind !== kinds.login)
    throw new Error("This client begins with TLS. Set Encrypt=no, because this door is on your own machine.");
  await ready();
  const plain = await reach(proxy, to);
  near.once("close", () => plain.destroy());
  plain.write(packets(kinds.before, before(to.tls ? wishes.on : wishes.never)));
  const back = new Pieces(plain);
  const theirs = encryptionIn((await next(back)).body);
  back.free();
  if (to.tls && (theirs === wishes.never || theirs === wishes.off)) throw new Error(`${to.host} speaks no TLS.`);
  if (!to.tls && theirs !== wishes.never && theirs !== wishes.off) throw new Error(`${to.host} wants TLS.`);
  let socket: Socket = plain;
  if (to.tls) {
    const wrapped = new Wrapped(plain);
    // With 1.3 more of that would come after the keys are agreed on, and nobody could say in which form.
    const own = await encrypt(proxy, wrapped, to, { maxVersion: "TLSv1.2" });
    wrapped.open = true;
    // The server hangs up when one piece of TLS holds more than one packet.
    own.setMaxSendFragment(mostInOne);
    socket = own;
  }
  socket.write(packets(kinds.login, signInAs(login.body, to)));
  return { socket, before: Buffer.alloc(0), after: from.free() };
}
/** An answer with an error in it, before anybody has signed in. */
export function errorFor(reason: string): Buffer {
  const text = utf16(reason.slice(0, 2000));
  const body = Buffer.concat([
    ...[Buffer.from([0x48, 0x48, 0, 0, 1, 14]), Buffer.from([(text.length / 2) & 0xff, (text.length / 2) >> 8]), text],
    ...[Buffer.of(0), Buffer.of(0), Buffer.alloc(4)],
  ]);
  const size = Buffer.alloc(2);
  size.writeUInt16LE(body.length);
  return packets(
    kinds.answer,
    Buffer.concat([Buffer.of(0xaa), size, body, Buffer.from([0xfd, 2, 0, 0, 0]), Buffer.alloc(8)]),
  );
}
