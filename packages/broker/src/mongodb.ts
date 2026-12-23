import { randomBytes } from "node:crypto";
import type { Duplex } from "node:stream";
import { type Document, deserialize, EJSON, serialize } from "bson";
import type { Work } from "./proxy";
import { scram } from "./scram";
import { encrypt, type Far, Pieces, reach } from "./wire";

export const codes = { message: 2013, query: 2004, packed: 2012 };
/** One message with one document, as every version since 3.6 speaks. */
export function message(document: Document, like?: Buffer): Buffer {
  const body = serialize(document);
  const head = Buffer.alloc(21);
  head.writeInt32LE(head.length + body.length, 0);
  if (like) like.copy(head, 4, 4, 12);
  else head.writeInt32LE(randomBytes(3).readUIntLE(0, 3), 4);
  head.writeInt32LE(codes.message, 12);
  // Whether an answer is expected stays as it was. A check sum would be about something else.
  if (like) head.writeUInt32LE(like.readUInt32LE(16) & ~1, 16);
  return Buffer.concat([head, body]);
}
/** The document of a message, with those that come in lists of their own at the place where they belong. */
export function documentIn(all: Buffer): Document {
  let found: Document | undefined;
  const lists: Document = {};
  const end = all.length - (all.readUInt32LE(16) & 1 ? 4 : 0);
  const read = (at: number) => {
    const size = all.readInt32LE(at);
    return { next: at + size, document: deserialize(all.subarray(at, at + size), { promoteValues: false }) };
  };
  for (let at = 20; at < end; ) {
    const kind = all[at++];
    if (kind === 0) {
      const { next, document } = read(at);
      found = document;
      at = next;
    } else if (kind === 1) {
      const until = at + all.readInt32LE(at);
      const from = all.indexOf(0, at + 4);
      const list: Document[] = [];
      lists[all.toString("utf8", at + 4, from)] = list;
      for (at = from + 1; at < until; ) {
        const { next, document } = read(at);
        list.push(document);
        at = next;
      }
    } else break;
  }
  if (!found) throw new Error("This is no message of MongoDB.");
  return { ...found, ...lists };
}
/** `find orders {"filter":{}}`: what it does, with what, and how. */
export function described(document: Document): string {
  const { $db, lsid, $clusterTime, $readPreference, txnNumber, ...rest } = document;
  const [[name = "", about] = [], ...more] = Object.entries(rest);
  const what = typeof about === "string" ? about : JSON.stringify(EJSON.serialize({ about }).about);
  return [name, what, ...(more.length ? [EJSON.stringify(Object.fromEntries(more))] : [])].join(" ");
}
/** The same for a command that somebody wrote as JSON. What is none goes nowhere, so nothing has to be said about it. */
export function describedText(text: string): string {
  try {
    return described(EJSON.parse(text) as Document);
  } catch {
    return text;
  }
}

/** Signs in before the client says its first word. The client needs no user of its own. */
export async function mongodb(proxy: Work, _: Duplex, to: Far, ready: () => Promise<void>) {
  await ready();
  const plain = await reach(proxy, to);
  const socket = to.tls ? await encrypt(proxy, plain, to) : plain;
  const back = new Pieces(socket);
  const ask = async (document: Document) => {
    socket.write(message({ ...document, $db: to.database }));
    const head = await back.take(4);
    const answer = documentIn(Buffer.concat([head, await back.take(head.readInt32LE() - 4)]));
    if (Number(answer.ok) !== 1) throw new Error(String(answer.errmsg ?? "The database refused."));
    return answer as Document & { payload: { buffer: Uint8Array }; conversationId: unknown; done: boolean };
  };
  const said = (answer: { payload: { buffer: Uint8Array } }) => Buffer.from(answer.payload.buffer).toString();
  const proof = scram(to.password ?? "", to.username);
  const first = await ask({ saslStart: 1, mechanism: "SCRAM-SHA-256", payload: Buffer.from(proof.first) });
  const { conversationId } = first;
  const last = await ask({ saslContinue: 1, conversationId, payload: Buffer.from(proof.final(said(first))) });
  proof.check(said(last));
  if (!last.done) await ask({ saslContinue: 1, conversationId, payload: Buffer.alloc(0) });
  return { socket, before: back.free(), after: Buffer.alloc(0) };
}
