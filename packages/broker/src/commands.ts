import { Transform } from "node:stream";
import { codes, described, documentIn, message as messageOf } from "./mongodb";
import { kinds, packets } from "./mssql";

/** Hears every command before it goes on. The answer is why it does not, or nothing. */
export type Judge = (command: string) => string | undefined;

/** The longest command that is read. A longer one is refused, because nobody could say what is in it. */
const most = 16 * 1024 * 1024;
type Head = {
  /** Of the whole message, with what comes before it. */
  size: number;
  /** Whether somebody has to read it. What is only data passes as it comes. */
  read: boolean;
};
/** Cuts a stream into messages, and lets each one that is a command be exchanged for another. */
function messages(head: (held: Buffer) => Head | undefined, take: (message: Buffer) => Buffer | Buffer[]) {
  let held: Buffer = Buffer.alloc(0);
  let passing = 0;
  return new Transform({
    transform(part: Buffer, _, next) {
      held = held.length ? Buffer.concat([held, part]) : part;
      try {
        while (held.length) {
          if (passing) {
            const now = held.subarray(0, passing);
            passing -= now.length;
            held = held.subarray(now.length);
            this.push(now);
            continue;
          }
          const found = head(held);
          if (!found) break;
          if (!found.read) {
            passing = found.size;
            continue;
          }
          if (found.size > most) throw new Error("This command is too long.");
          if (held.length < found.size) break;
          const message = held.subarray(0, found.size);
          held = held.subarray(found.size);
          for (const one of [take(message)].flat()) this.push(one);
        }
        next();
      } catch (error) {
        next(error as Error);
      }
    },
  });
}

const quoted = (text: string) => `'${text.replaceAll("'", "''").replaceAll("\\", "/")}'`;
/**
 * A refused command is exchanged for one that fails with our words. So the
 * answer comes in its turn, whatever was sent before and after it, and a
 * transaction ends as after any other failure.
 */
const failing = {
  postgresql: (why: string) =>
    `do $hirz$ begin raise exception using errcode = '42501', message = ${quoted(why)}; end $hirz$`,
  /** One that is only read now and runs later has to fail when it is read, or what comes with it fails first in words of its own. */
  whenRead: (why: string) => `select ${quoted(why)}::int`,
  mysql: (why: string) => `signal sqlstate '42000' set message_text = ${quoted(why.slice(0, 120))}`,
};

/** PostgreSQL: a letter, a length, and then the text of a statement in `Q` and `P`. */
const postgres = (fail: (why: string) => string) => (judge: Judge) => {
  const message = (type: string, body: Buffer) => {
    const head = Buffer.alloc(5);
    head.write(type);
    head.writeInt32BE(body.length + 4, 1);
    return Buffer.concat([head, body]);
  };
  return messages(
    (held) => {
      if (held.length < 5) return;
      return { size: held.readInt32BE(1) + 1, read: "QPF".includes(String.fromCharCode(held[0]!)) };
    },
    (one) => {
      const type = String.fromCharCode(one[0]!);
      const body = one.subarray(5);
      if (type === "F") {
        const why = judge(`function ${body.readUInt32BE(0)}`);
        return why ? message("Q", Buffer.from(`${fail(why)}\0`)) : one;
      }
      const from = type === "P" ? body.indexOf(0) + 1 : 0;
      const end = body.indexOf(0, from);
      const why = judge(body.toString("utf8", from, end));
      if (!why) return one;
      const instead = type === "P" ? failing.whenRead(why) : fail(why);
      return message(type, Buffer.concat([body.subarray(0, from), Buffer.from(instead), body.subarray(end)]));
    },
  );
};

/** MySQL: a length and a number that begins again with each command, and then a byte that says which. */
const withText = new Map([
  [0x03, ""],
  [0x16, ""],
  [0x02, "use "],
]);
/** What the client says about statements that were read before, about itself, and what goes with a statement. */
const harmless = new Set([0x00, 0x01, 0x04, 0x09, 0x0e, 0x17, 0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1f]);
const mysql = (judge: Judge) => {
  const query = (text: string) => {
    const body = Buffer.concat([Buffer.of(3), Buffer.from(text)]);
    const head = Buffer.alloc(4);
    head.writeUIntLE(body.length, 0, 3);
    return Buffer.concat([head, body]);
  };
  return messages(
    (held) => {
      if (held.length < 4) return;
      const size = held.readUIntLE(0, 3) + 4;
      if (size === 4) return { size, read: false };
      if (held.length < 5) return;
      return { size, read: held[3] === 0 && !harmless.has(held[4]!) };
    },
    (one) => {
      // The rest of it would come in packets that nobody reads.
      if (one.length >= 0xffffff + 4) throw new Error("This command is too long.");
      const before = withText.get(one[4]!);
      // Another user, a copy of everything, and the like.
      const said = judge(before === undefined ? `command ${one[4]}` : before + one.toString("utf8", 5));
      const why = before === undefined ? "Only statements are allowed here." : said;
      return why ? query(failing.mysql(why)) : one;
    },
  );
};

type Login = { username: string; password: string | null };
/** Redis: a list of words, each with its length, or a plain line. */
const redis = (judge: Judge, login?: Login) => {
  /** Where the command ends and what it says, or nothing while it is not all there. */
  const read = (held: Buffer): { size: number; words: string[] } | undefined => {
    const line = (from: number) => {
      const end = held.indexOf("\r\n", from);
      return end < 0 ? undefined : { text: held.toString("latin1", from, end), next: end + 2 };
    };
    if (held[0] !== 42) {
      const end = held.indexOf("\n");
      if (end < 0) return;
      return { size: end + 1, words: held.toString("utf8", 0, end).trim().split(/\s+/) };
    }
    const first = line(0);
    if (!first) return;
    let at = first.next;
    const words: string[] = [];
    for (let i = 0; i < Number(first.text.slice(1)); i++) {
      const size = line(at);
      if (!size) return;
      const length = Number(size.text.slice(1));
      if (!(size.text[0] === "$" && length >= 0)) throw new Error("This is no command of Redis.");
      if (held.length < size.next + length + 2) return;
      words.push(held.toString("utf8", size.next, size.next + length));
      at = size.next + length + 2;
    }
    return { size: at, words };
  };
  return messages(
    (held) => {
      const found = read(held);
      if (!found && held.length > most) throw new Error("This command is too long.");
      return found && { size: found.size, read: true };
    },
    (one) => {
      const { words } = read(one)!;
      if (!words.join("")) return one;
      const [name = ""] = words;
      const say = (...words: string[]) =>
        Buffer.from(
          `*${words.length}\r\n${words.map((word) => `$${Buffer.byteLength(word)}\r\n${word}\r\n`).join("")}`,
        );
      // Many programs sign in, whatever is there. Whoever they say they are, they stay who they are here.
      const auth = /^hello$/i.test(name) ? words.findIndex((word) => /^auth$/i.test(word)) : -1;
      if (auth > 0) return say(...words.slice(0, auth), ...words.slice(auth + 3));
      if (/^auth$/i.test(name))
        return login?.password
          ? say("AUTH", ...(login.username ? [login.username] : []), login.password)
          : say("One is signed in here already.");
      const why = judge(words.join(" "));
      return why ? say(why.replace(/[^\x20-\x7e]+/g, "'").slice(0, 120)) : one;
    },
  );
};

/** Statements that a procedure of SQL Server gets as a text, by the number of that procedure. */
const textAt = new Map([
  [2, 1],
  [3, 3],
  [5, 3],
  [10, 0],
  [11, 2],
  [13, 2],
]);
/** What is only about statements that were read before. */
const handles = new Set([1, 4, 6, 7, 8, 9, 12, 15]);
/** The texts among the values of a call, in their order. Another kind of value ends the search. */
function valuesIn(body: Buffer, from: number): (string | undefined)[] {
  const found: (string | undefined)[] = [];
  for (let at = from; at < body.length; ) {
    at += 1 + body[at]! * 2 + 1;
    const type = body[at++];
    // Numbers, with how many bytes one may have and how many this one has.
    if (type === 0x26) {
      at += 2 + body[at + 1]!;
      found.push(undefined);
    } else if (type === 0xe7) {
      const longest = body.readUInt16LE(at);
      at += 7;
      if (longest !== 0xffff) {
        const size = body.readUInt16LE(at);
        at += 2;
        found.push(size === 0xffff ? "" : body.toString("utf16le", at, at + size));
        at += size === 0xffff ? 0 : size;
        continue;
      }
      at += 8;
      const parts: Buffer[] = [];
      for (;;) {
        const size = body.readUInt32LE(at);
        at += 4;
        if (!size) break;
        parts.push(body.subarray(at, at + size));
        at += size;
      }
      found.push(Buffer.concat(parts).toString("utf16le"));
    } else if (type === 0x63) {
      at += 9;
      const size = body.readInt32LE(at);
      at += 4;
      found.push(size < 0 ? "" : body.toString("utf16le", at, at + size));
      at += Math.max(0, size);
    } else break;
  }
  return found;
}
/** SQL Server: packets that belong together until one says that it is the last. */
const mssql = (judge: Judge) => {
  let held: { kind: number; parts: Buffer[]; size: number } | undefined;
  /** Every message of version 7.2 and later begins with what goes with it, such as its transaction. */
  const around = (body: Buffer) => {
    const size = body.length >= 4 ? body.readUInt32LE(0) : 0;
    return size >= 4 && size <= body.length ? size : 0;
  };
  const said = (kind: number, body: Buffer): string => {
    const from = around(body);
    if (kind === kinds.batch) return body.toString("utf16le", from);
    if (kind !== kinds.procedure) return `message ${kind}`;
    const length = body.readUInt16LE(from);
    if (length !== 0xffff) return `exec ${body.toString("utf16le", from + 2, from + 2 + length * 2)}`;
    const number = body.readUInt16LE(from + 2);
    const text = textAt.has(number) ? valuesIn(body, from + 6)[textAt.get(number)!] : undefined;
    return text ?? (handles.has(number) ? "" : `exec procedure ${number}`);
  };
  /** An end of a transaction, a stop, and what comes after a statement that was read. */
  const harmless = new Set([6, 14]);
  return messages(
    (part) => {
      if (part.length < 8) return;
      return { size: part.readUInt16BE(2), read: !harmless.has(part[0]!) };
    },
    (one) => {
      held ??= { kind: one[0]!, parts: [], size: 0 };
      held.parts.push(one);
      held.size += one.length;
      if (held.size > most) throw new Error("This command is too long.");
      if (!(one[1]! & 1)) return [];
      const { kind, parts } = held;
      held = undefined;
      const body = Buffer.concat(parts.map((part) => part.subarray(8)));
      const command = said(kind, body);
      const why = command && judge(command);
      if (!why) return parts;
      const text = `throw 50403, N${quoted(why)}, 1;`;
      return packets(
        kinds.batch,
        Buffer.concat([body.subarray(0, around(body)), Buffer.from(text, "utf16le")]),
        Math.max(512, parts[0]!.length),
      );
    },
  );
};

/** What drivers ask on their own, and what goes on with an answer that somebody was allowed to have. */
const ofDrivers =
  /^(hello|ismaster|ping|buildinfo|endsessions|getmore|killcursors|connectionstatus|committransaction|aborttransaction)$/i;
/** MongoDB: documents, of which the first name is the command. */
const mongo = (judge: Judge) =>
  messages(
    (held) => (held.length < 16 ? undefined : { size: held.readInt32LE(0), read: true }),
    (one) => {
      const code = one.readInt32LE(12);
      if (code === codes.query) {
        // The way that drivers say hello to versions they do not know yet.
        const [from, to] = [20, one.indexOf(0, 20)];
        const name = Object.keys(documentIn(Buffer.concat([Buffer.alloc(20), Buffer.of(0), one.subarray(to + 9)])))[0];
        if (one.toString("utf8", from, to) === "admin.$cmd" && ofDrivers.test(name ?? "")) return one;
      }
      if (code !== codes.message) throw new Error("Connect without compression, or nobody could read the commands.");
      const document = documentIn(one);
      const [name = ""] = Object.keys(document);
      if (ofDrivers.test(name)) return one;
      // Another user would have other rights than those that somebody gave here.
      const own = /^(saslstart|saslcontinue|authenticate|logout)$/i.test(name);
      const why = own ? "One is signed in here already." : judge(described(document));
      return why ? messageOf({ [why]: 1, $db: "admin" }, one) : one;
    },
  );

/** What reads the commands of a program before they go on, for each kind of database. */
export const commandReaders = {
  postgresql: postgres(failing.postgresql),
  cockroachdb: postgres(failing.postgresql),
  mysql,
  redis,
  mssql,
  mongodb: mongo,
} satisfies Record<string, (judge: Judge, login: Login) => Transform>;
