import type { Duplex } from "node:stream";
import type { Work } from "./proxy";
import { encrypt, type Far, Pieces, reach } from "./wire";

const command = (...words: string[]) =>
  Buffer.from(`*${words.length}\r\n${words.map((word) => `$${Buffer.byteLength(word)}\r\n${word}\r\n`).join("")}`);
export const errorFor = (reason: string) => Buffer.from(`-ERR ${reason.replace(/[\r\n]+/g, " ")}\r\n`);

/** Signs in before the agent says its first word. */
export async function redis(proxy: Work, _: Duplex, to: Far, ready: () => Promise<void>) {
  await ready();
  const plain = await reach(proxy, to);
  const socket = to.tls ? await encrypt(proxy, plain, to) : plain;
  const back = new Pieces(socket);
  if (to.password !== null) {
    socket.write(command("AUTH", ...(to.username ? [to.username] : []), to.password));
    const said = await back.line();
    if (said !== "+OK") throw new Error(said.replace(/^-/, ""));
  }
  return { socket, before: back.free(), after: Buffer.alloc(0) };
}
