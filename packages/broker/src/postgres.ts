import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import type { Work } from "./proxy";
import { encrypt, type Far, Pieces, reach } from "./wire";

const codes = { cancel: 80_877_102, tls: 80_877_103, gss: 80_877_104 };
const word = (value: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeInt32BE(value);
  return bytes;
};
const text = (value: string) => Buffer.from(`${value}\0`);
const message = (type: string, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from(type), word(body.length + 4), body]);
};
export const errorFor = (reason: string) =>
  message("E", text("SFATAL"), text("VFATAL"), text("C28000"), text(`M${reason}`), Buffer.from([0]));
async function next(from: Pieces) {
  const head = await from.take(5);
  const body = await from.take(head.readInt32BE(1) - 4);
  return { type: String.fromCharCode(head[0]!), body, raw: Buffer.concat([head, body]) };
}
const md5 = (...parts: (string | Buffer)[]) => {
  const hash = createHash("md5");
  for (const part of parts) hash.update(part);
  return hash.digest("hex");
};

/** Proves that it knows the password without sending it, as RFC 7677 describes. */
function scram(password: string) {
  const nonce = randomBytes(18).toString("base64");
  const first = `n=,r=${nonce}`;
  let expected = "";
  return {
    first: `n,,${first}`,
    final(said: string) {
      const { r = "", s = "", i = "" } = Object.fromEntries(said.split(",").map((part) => [part[0], part.slice(2)]));
      if (!r.startsWith(nonce)) throw new Error("The database gave a wrong answer to the sign-in.");
      const salted = pbkdf2Sync(password.normalize("NFKC"), Buffer.from(s, "base64"), Number(i), 32, "sha256");
      const hmac = (key: Buffer, what: string) => createHmac("sha256", key).update(what).digest();
      const clientKey = hmac(salted, "Client Key");
      const last = `c=biws,r=${r}`;
      const all = `${first},${said},${last}`;
      const signature = hmac(createHash("sha256").update(clientKey).digest(), all);
      expected = hmac(hmac(salted, "Server Key"), all).toString("base64");
      return `${last},p=${Buffer.from(clientKey.map((byte, at) => byte ^ signature[at]!)).toString("base64")}`;
    },
    check(said: string) {
      if (said !== `v=${expected}`) throw new Error("The database could not prove that it knows the user.");
    },
  };
}

async function far(proxy: Work, to: Far): Promise<Socket> {
  const socket = await reach(proxy, to);
  if (!to.tls) return socket;
  socket.write(Buffer.concat([word(8), word(codes.tls)]));
  const pieces = new Pieces(socket);
  const [answer] = await pieces.take(1);
  pieces.free();
  if (answer !== 83) {
    socket.destroy();
    throw new Error(`${to.host} speaks no TLS.`);
  }
  return encrypt(proxy, socket, to);
}

/**
 * Plays the server to the agent, which needs no password, and signs in at the
 * real one. From then on both sides speak with each other.
 */
export async function postgres(proxy: Work, near: Duplex, to: Far, ready: () => Promise<void>) {
  const from = new Pieces(near);
  for (;;) {
    const size = (await from.take(4)).readInt32BE();
    const body = await from.take(size - 4);
    const code = body.readInt32BE();
    if (code === codes.tls || code === codes.gss) {
      near.write("N");
      continue;
    }
    if (code === codes.cancel) {
      // It has a number that only this one connection was told, so it can stop nothing else.
      const other = await far(proxy, to);
      other.end(Buffer.concat([word(size), body]));
      near.end();
      return;
    }
    if (code >> 16 !== 3) throw new Error("This is no PostgreSQL client that we know.");
    await ready();
    const parts = body.subarray(4).toString().split("\0");
    const wishes: [string, string][] = [];
    for (let i = 0; parts[i]; i += 2) wishes.push([parts[i]!, parts[i + 1] ?? ""]);
    const unknown = wishes.filter(([name]) => name.startsWith("_pq_."));
    if (code & 0xffff || unknown.length)
      near.write(message("v", word(3 << 16), word(unknown.length), ...unknown.map(([name]) => text(name))));
    const rest = wishes.filter(([name]) => !/^(user|database|replication|_pq_\..*)$/.test(name));
    const socket = await far(proxy, to);
    near.once("close", () => socket.destroy());
    const parameters = [["user", to.username], ["database", to.database], ...rest].flat().map((one) => text(one!));
    const hello = Buffer.concat([word(3 << 16), ...parameters, Buffer.from([0])]);
    socket.write(Buffer.concat([word(hello.length + 4), hello]));
    const back = new Pieces(socket);
    await signIn(back, socket, to);
    near.write(message("R", word(0)));
    return { socket, before: back.free(), after: from.free() };
  }
}
async function signIn(back: Pieces, socket: Socket, { username, password }: Far) {
  const known = password ?? "";
  const proof = scram(known);
  for (;;) {
    const { type, body, raw } = await next(back);
    if (type === "E") {
      const reason =
        raw
          .toString()
          .split("\0")
          .find((part) => part.startsWith("M")) ?? "MThe database refused.";
      throw new Error(reason.slice(1));
    }
    if (type !== "R") continue;
    const kind = body.readInt32BE();
    if (kind === 0) return;
    if (kind === 3) socket.write(message("p", text(known)));
    else if (kind === 5) socket.write(message("p", text(`md5${md5(md5(known, username), body.subarray(4))}`)));
    else if (kind === 10) {
      if (
        !body
          .toString()
          .split("\0")
          .some((name) => name.endsWith("SCRAM-SHA-256"))
      )
        throw new Error("The database asks for a way to sign in that we do not know.");
      const first = Buffer.from(proof.first);
      socket.write(message("p", text("SCRAM-SHA-256"), word(first.length), first));
    } else if (kind === 11) socket.write(message("p", Buffer.from(proof.final(body.subarray(4).toString()))));
    else if (kind === 12) proof.check(body.subarray(4).toString());
    else throw new Error("The database asks for a way to sign in that we do not know.");
  }
}
