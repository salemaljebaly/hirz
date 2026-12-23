import { constants, createHash, publicEncrypt, randomBytes } from "node:crypto";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import type { Work } from "./proxy";
import { encrypt, type Far, Pieces, reach } from "./wire";

const can = {
  database: 0x8,
  compress: 0x20,
  protocol41: 0x200,
  tls: 0x800,
  secure: 0x8000,
  plugin: 0x80000,
  attributes: 0x100000,
  longAnswer: 0x200000,
  zstd: 0x4000000,
  queryAttributes: 0x8000000,
};
const packet = (sequence: number, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(4);
  head.writeUIntLE(body.length, 0, 3);
  head[3] = sequence;
  return Buffer.concat([head, body]);
};
const text = (value: string) => Buffer.from(`${value}\0`);
const uint32 = (value: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value >>> 0);
  return bytes;
};
export const errorFor = (reason: string, sequence = 2) =>
  packet(sequence, Buffer.from([0xff, 0x15, 0x04]), Buffer.from(`#28000${reason}`));
async function next(from: Pieces) {
  const head = await from.take(4);
  return { sequence: head[3]!, body: await from.take(head.readUIntLE(0, 3)) };
}
const hash = (kind: string, ...parts: Buffer[]) => createHash(kind).update(Buffer.concat(parts)).digest();
const xor = (a: Buffer, b: Buffer) => Buffer.from(a.map((byte, at) => byte ^ b[at % b.length]!));

/** What each way to sign in wants to hear, so that the password itself is not sent. */
function proofOf(plugin: string, password: string, salt: Buffer): Buffer {
  if (!password) return Buffer.alloc(0);
  const known = Buffer.from(password);
  if (plugin === "mysql_native_password") {
    const once = hash("sha1", known);
    return xor(once, hash("sha1", salt, hash("sha1", once)));
  }
  if (plugin === "caching_sha2_password") {
    const once = hash("sha256", known);
    return xor(once, hash("sha256", hash("sha256", once), salt));
  }
  throw new Error(`The database asks for ${plugin}, which we do not know.`);
}
function readHello(body: Buffer) {
  let at = body.indexOf(0) + 1;
  const start = body.subarray(0, at + 4);
  at += 4;
  const first = body.subarray(at, at + 8);
  at += 9;
  const low = body.readUInt16LE(at);
  const middle = body.subarray(at + 2, at + 5);
  const high = body.readUInt16LE(at + 5);
  const second = body.subarray(at + 18, at + 30);
  const plugin = body
    .subarray(at + 31)
    .toString()
    .split("\0")[0]!;
  return { start, middle, able: (low | (high << 16)) >>> 0, salt: Buffer.concat([first, second]), plugin };
}

/** Both sides must agree on the same abilities, because after the sign-in nobody translates between them. */
export async function mysql(proxy: Work, near: Duplex, to: Far, ready: () => Promise<void>) {
  await ready();
  let socket: Socket = await reach(proxy, to);
  near.once("close", () => socket.destroy());
  let back = new Pieces(socket);
  const { body } = await next(back);
  if (body[0] === 0xff) throw new Error(body.subarray(3).toString());
  const hello = readHello(body);
  // Whatever would change the bytes later, or start a second sign-in, is not offered.
  const able = (hello.able & ~(can.tls | can.compress | can.zstd | can.attributes)) >>> 0;
  const ours = randomBytes(20).map((byte) => (byte % 94) + 33);
  near.write(
    packet(
      0,
      hello.start,
      Buffer.from(ours.subarray(0, 8)),
      Buffer.from([0, able & 0xff, (able >>> 8) & 0xff]),
      hello.middle,
      Buffer.from([(able >>> 16) & 0xff, (able >>> 24) & 0xff, 21]),
      Buffer.alloc(10),
      Buffer.from(ours.subarray(8)),
      Buffer.from([0]),
      text("caching_sha2_password"),
    ),
  );
  const from = new Pieces(near);
  const said = await next(from);
  const wants = said.body.readUInt32LE(0);
  if (!(wants & can.protocol41)) throw new Error("This client of MySQL is too old.");
  const agreed =
    ((wants & able & ~can.database) | can.plugin | can.secure | can.longAnswer | (to.database ? can.database : 0)) >>>
    0;
  const start = (flags: number) => Buffer.concat([uint32(flags), said.body.subarray(4, 9), Buffer.alloc(23)]);
  let sequence = 1;
  if (to.tls) {
    if (!(hello.able & can.tls)) throw new Error(`${to.host} speaks no TLS.`);
    socket.write(packet(sequence++, start(agreed | can.tls)));
    back.free();
    socket = await encrypt(proxy, socket, to);
    back = new Pieces(socket);
  }
  const password = to.password ?? "";
  let { salt, plugin } = hello;
  const proof = proofOf(plugin, password, salt);
  socket.write(
    packet(
      sequence,
      start(to.tls ? agreed | can.tls : agreed),
      text(to.username),
      Buffer.from([proof.length]),
      proof,
      ...(to.database ? [text(to.database)] : []),
      text(plugin),
    ),
  );
  for (;;) {
    const { sequence: theirs, body } = await next(back);
    const answer = (...parts: Buffer[]) => socket.write(packet(theirs + 1, ...parts));
    if (body[0] === 0xff) throw new Error(body.subarray(9).toString());
    if (body[0] === 0) {
      // A client that has sent a proof waits for a word about it first. One without a password sends at most one empty byte.
      const own = (said.body[said.body.indexOf(0, 32) + 1] ?? 0) > 1;
      if (own) near.write(packet(said.sequence + 1, Buffer.from([1, 3])));
      near.write(packet(said.sequence + (own ? 2 : 1), body));
      return { socket, before: back.free(), after: from.free() };
    }
    if (body[0] === 0xfe) {
      const end = body.indexOf(0, 1);
      plugin = body.subarray(1, end).toString();
      salt = Buffer.from(body.subarray(end + 1, end + 21));
      answer(proofOf(plugin, password, salt));
    } else if (body[0] === 1 && body[1] === 4) {
      // It does not remember this user, so it has to see the password once.
      if (to.tls) answer(text(password));
      else answer(Buffer.from([2]));
    } else if (body[0] === 1 && body.length > 2)
      answer(
        publicEncrypt(
          { key: body.subarray(1).toString(), padding: constants.RSA_PKCS1_OAEP_PADDING },
          xor(text(password), salt),
        ),
      );
  }
}
