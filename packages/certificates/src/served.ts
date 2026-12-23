import { randomBytes } from "node:crypto";
import { connect as openSocket, type Socket } from "node:net";
import { connect as openTls } from "node:tls";
import { pemOf } from "./encode";

/** Which certificates a server shows, without checking them and without a word about who asks. */
type Place = { host: string; port: number };
/** How a server is asked to begin with TLS, where it does not begin with it. */
export type Opening = "tls" | "smtp" | "imap" | "pop3" | "ftp" | "ldap" | "postgres" | "mysql" | "rdp";
const byPort: Record<number, Opening> = {
  21: "ftp",
  25: "smtp",
  110: "pop3",
  143: "imap",
  389: "ldap",
  587: "smtp",
  3268: "ldap",
  3306: "mysql",
  3389: "rdp",
  5432: "postgres",
};
export const openingFor = (port: number): Opening => byPort[port] ?? "tls";
/** Where certificates are found most. */
export const usualPorts = [443, 8443, 636, 993, 995, 465, 587, 25, 143, 5432, 3306, 3389];

/** What a server says, read piece by piece. */
class Talk {
  private held: Buffer = Buffer.alloc(0);
  private wake: (() => void) | undefined;
  private over = false;
  constructor(
    readonly socket: Socket,
    private readonly until: number,
  ) {
    socket.on("data", (chunk: Buffer) => {
      this.held = Buffer.concat([this.held, chunk]);
      this.wake?.();
    });
    const end = () => {
      this.over = true;
      this.wake?.();
    };
    socket.on("close", end).on("end", end).on("error", end);
  }
  /** Whatever this finds in what has come so far, and it is taken away from there. */
  async read<T>(find: (held: Buffer) => { value: T; size: number } | undefined): Promise<T> {
    for (;;) {
      const found = find(this.held);
      if (found) {
        this.held = this.held.subarray(found.size);
        return found.value;
      }
      const left = this.until - Date.now();
      if (this.over || left <= 0 || this.held.length > 1 << 20) throw new Error("Nothing more came.");
      await new Promise<void>((done) => {
        const timer = setTimeout(done, left);
        this.wake = () => {
          clearTimeout(timer);
          done();
        };
      });
    }
  }
  bytes = (size: number) =>
    this.read((held) => (held.length >= size ? { value: Buffer.from(held.subarray(0, size)), size } : undefined));
  /** An answer of one or more lines, up to the line that ends it. */
  line = (last: RegExp) =>
    this.read((held) => {
      const text = held.toString("latin1");
      const end = last.exec(text);
      const stop = end ? text.indexOf("\n", end.index) : -1;
      return stop < 0 ? undefined : { value: text.slice(0, stop), size: stop + 1 };
    });
  say = (text: string | Uint8Array) => void this.socket.write(text);
  /** Leaves the socket to somebody else. */
  release() {
    this.socket.removeAllListeners();
    this.socket.on("error", () => {});
  }
}

const need = (right: boolean) => {
  if (!right) throw new Error("It does not offer TLS.");
};
const openings: Record<Opening, (talk: Talk) => Promise<void>> = {
  tls: async () => {},
  async smtp({ line, say }) {
    need((await line(/^\d{3} /m)).startsWith("220"));
    say("EHLO localhost\r\n");
    need(/STARTTLS/i.test(await line(/^\d{3} /m)));
    say("STARTTLS\r\n");
    need((await line(/^\d{3} /m)).startsWith("220"));
  },
  async ftp({ line, say }) {
    need((await line(/^\d{3} /m)).startsWith("220"));
    say("AUTH TLS\r\n");
    need((await line(/^\d{3} /m)).startsWith("234"));
  },
  async imap({ line, say }) {
    need((await line(/^\* /m)).startsWith("* OK"));
    say("a STARTTLS\r\n");
    need(/^a OK/im.test(await line(/^a /im)));
  },
  async pop3({ line, say }) {
    need((await line(/^[+-]/m)).startsWith("+OK"));
    say("STLS\r\n");
    need((await line(/^[+-]/m)).startsWith("+OK"));
  },
  async ldap({ bytes, say }) {
    // The extended request 1.3.6.1.4.1.1466.20037.
    say(Buffer.from("301d02010177188016312e332e362e312e342e312e313436362e3230303337", "hex"));
    const [, size = 0] = await bytes(2);
    const long = size & 0x80 ? Number.parseInt((await bytes(size & 0x7f)).toString("hex"), 16) : size;
    need((await bytes(Math.min(long, 10_000))).includes(Buffer.from([0x0a, 1, 0])));
  },
  async postgres({ bytes, say }) {
    say(Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]));
    need((await bytes(1)).toString() === "S");
  },
  async mysql({ bytes, say }) {
    const head = await bytes(4);
    const hello = await bytes(head.readUIntLE(0, 3));
    const flags = hello.indexOf(0, 1) + 1 + 4 + 8 + 1;
    need(hello[0] === 10 && (hello.readUInt16LE(flags) & 0x800) !== 0);
    // Protocol 4.1, TLS, and a password that will never be sent.
    say(Buffer.concat([Buffer.from([32, 0, 0, 1, 0, 0x8a, 0, 0, 0, 0, 0, 1, 45]), Buffer.alloc(23)]));
  },
  async rdp({ bytes, say }) {
    say(Buffer.from("030000130ee000000000000100080003000000", "hex"));
    const answer = await bytes((await bytes(4)).readUInt16BE(2) - 4);
    need(answer[7] === 2);
  },
};

const u16 = (n: number) => Buffer.from([n >> 8, n & 255]);
const sized = (bytes: Buffer, width: 1 | 2 | 3) => {
  const size = Buffer.alloc(width);
  size.writeUIntBE(bytes.length, 0, width);
  return Buffer.concat([size, bytes]);
};
/** Suites and signatures that a server can only answer with a certificate of this kind. */
const kinds = {
  rsa: { suites: [0xc02f, 0xc030, 0xcca8, 0xc027, 0xc013, 0xc014, 0x9c, 0x9d, 0x3c, 0x2f, 0x35] },
  ecdsa: { suites: [0xc02b, 0xc02c, 0xcca9, 0xc023, 0xc009, 0xc00a] },
};
const signatures = {
  rsa: [0x0804, 0x0805, 0x0806, 0x0401, 0x0501, 0x0601, 0x0201],
  ecdsa: [0x0403, 0x0503, 0x0603, 0x0807, 0x0203],
};
const newer = {
  rsa: "rsa_pss_rsae_sha256:rsa_pss_rsae_sha384:rsa_pss_rsae_sha512",
  ecdsa: "ecdsa_secp256r1_sha256:ecdsa_secp384r1_sha384:ecdsa_secp521r1_sha512:ed25519",
};
const isName = (name: string | undefined): name is string => !!name && !/^[\d.]+$|:/.test(name);
/**
 * The first message of TLS 1.2. In that version the certificate comes in the
 * clear, before the server asks for one of ours, so nothing has to be finished.
 */
function hello(kind: keyof typeof kinds, serverName: string | undefined) {
  const list = (values: number[]) => sized(Buffer.concat(values.map(u16)), 2);
  const extension = (type: number, body: Buffer) => Buffer.concat([u16(type), sized(body, 2)]);
  const name = isName(serverName)
    ? [extension(0, sized(Buffer.concat([Buffer.from([0]), sized(Buffer.from(serverName), 2)]), 2))]
    : [];
  const extensions = Buffer.concat([
    ...name,
    extension(10, list([29, 23, 24, 25])),
    extension(11, Buffer.from([1, 0])),
    extension(13, list(signatures[kind])),
  ]);
  const body = Buffer.concat([
    ...[u16(0x0303), randomBytes(32), Buffer.from([0]), list(kinds[kind].suites), Buffer.from([1, 0])],
    sized(extensions, 2),
  ]);
  const message = Buffer.concat([Buffer.from([1]), sized(body, 3)]);
  return Buffer.concat([Buffer.from([22]), u16(0x0301), sized(message, 2)]);
}
/** The certificates in the answer, or nothing when the server cannot speak this way. */
async function shownIn({ bytes }: Talk): Promise<string[] | undefined> {
  let messages: Buffer = Buffer.alloc(0);
  for (;;) {
    const head = await bytes(5);
    const body = await bytes(head.readUInt16BE(3));
    if (head[0] !== 22) return;
    messages = Buffer.concat([messages, body]);
    while (messages.length >= 4) {
      const size = messages.readUIntBE(1, 3);
      if (messages.length < 4 + size) break;
      const message = messages.subarray(4, 4 + size);
      if (messages[0] === 11) {
        const found: string[] = [];
        for (let at = 3; at + 3 <= message.length; ) {
          const length = message.readUIntBE(at, 3);
          found.push(pemOf("CERTIFICATE", message.subarray(at + 3, at + 3 + length)));
          at += 3 + length;
        }
        return found.length ? found : undefined;
      }
      messages = messages.subarray(4 + size);
    }
  }
}
/** For servers that speak nothing older than TLS 1.3. */
const newest = (kind: keyof typeof newer, socket: Socket, serverName: string | undefined, until: number) =>
  new Promise<string[] | undefined>((done) => {
    const tls = openTls({
      ...{ socket, rejectUnauthorized: false, minVersion: "TLSv1.3", sigalgs: newer[kind] },
      ...(isName(serverName) && { servername: serverName }),
    });
    const end = (found?: string[]) => {
      clearTimeout(timer);
      tls.destroy();
      done(found);
    };
    const timer = setTimeout(end, Math.max(0, until - Date.now()));
    tls.on("error", () => end());
    tls.on("close", () => end());
    tls.once("secureConnect", () => {
      const own = tls.getPeerX509Certificate();
      end(own && [own.toString()]);
    });
  });

type Ask = {
  /** A way to the server. It is asked for again with each connection. */
  reach: () => Promise<Place>;
  serverName?: string | undefined;
  opening?: Opening;
  /** How long one connection may take, in milliseconds. */
  patience?: number;
};
export type Served =
  /** Nobody is there, or whoever is there says nothing. */
  | { state: "silent" }
  /** Somebody answers, and has no certificate. */
  | { state: "plain" }
  /** Each with those that the server sends along, its own first. */
  | { state: "found"; chains: string[][] };

/** A server may have one certificate with RSA and another with ECDSA, and shows each only to those who ask for it. */
export async function servedAt({ reach, serverName, opening = "tls", patience = 5000 }: Ask): Promise<Served> {
  let answered = false;
  const once = async (work: (talk: Talk, until: number) => Promise<string[] | undefined>) => {
    let socket: Socket | undefined;
    const until = Date.now() + patience;
    try {
      const place = await reach();
      socket = openSocket({ ...place, noDelay: true });
      const opened = socket;
      await new Promise<void>((done, fail) => {
        const timer = setTimeout(() => fail(new Error("Nobody answered.")), patience);
        opened.once("connect", () => {
          clearTimeout(timer);
          done();
        });
        opened.once("error", (error) => {
          clearTimeout(timer);
          fail(error);
        });
      });
      const talk = new Talk(opened, until);
      answered = true;
      await openings[opening](talk);
      return await work(talk, until);
    } catch {
      return;
    } finally {
      socket?.destroy();
    }
  };
  const older = (kind: keyof typeof kinds) =>
    once(async (talk) => {
      talk.say(hello(kind, serverName));
      return shownIn(talk);
    });
  const first = await older("ecdsa");
  if (!answered) return { state: "silent" };
  const chains = [first, await older("rsa")];
  if (!chains.some(Boolean))
    for (const kind of ["ecdsa", "rsa"] as const)
      chains.push(
        await once((talk, until) => {
          talk.release();
          return newest(kind, talk.socket, serverName, until);
        }),
      );
  const found = new Map(chains.flatMap((chain) => (chain ? [[chain[0]!, chain] as const] : [])));
  return found.size ? { state: "found", chains: [...found.values()] } : { state: "plain" };
}
