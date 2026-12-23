import { connect, type Socket } from "node:net";
import { connect as connectTls } from "node:tls";
import type { ConnectionSettings } from "@hirz/contracts";
import { issuing } from "../credentials";
import { type Fetch, ProviderError } from "../http";
import { type Reach, type Sql, sqlIssuer, sqlService, tlsOf } from "./sql";

/**
 * SAP ASE speaks TDS 5.0, which no maintained driver for this runtime knows.
 * Users are made with statements that answer with messages and no rows, so this
 * is the part of the protocol that signs in, sends text and reads whether it
 * went well.
 */
const packet = { login: 2, query: 1 };
const size = 512;
const latin = (text: string) => Buffer.from(text, "latin1");
/** Text in a field of a fixed width, and then how long it is. */
function field(text: string, width: number) {
  const bytes = latin(text);
  if (bytes.length > width)
    throw new ProviderError("SAP ASE", 400, "too_long", `SAP ASE takes at most ${width} characters here.`);
  return Buffer.concat([bytes, Buffer.alloc(width - bytes.length), Buffer.from([bytes.length])]);
}
const loginRecord = (user: string, password: string) =>
  Buffer.concat([
    field("hirz", 30),
    field(user, 30),
    field(password, 30),
    field("1", 30),
    // Little endian numbers, ASCII text and IEEE floats.
    Buffer.from([3, 1, 6, 10, 9, 1]),
    Buffer.from([1, 0, 0]),
    Buffer.alloc(4),
    Buffer.alloc(3),
    field("hirz", 30),
    field("", 30),
    Buffer.concat([
      Buffer.from([0, latin(password).length]),
      latin(password),
      Buffer.alloc(253 - latin(password).length),
    ]),
    Buffer.from([latin(password).length + 2]),
    Buffer.from([5, 0, 0, 0]),
    field("CT-Library", 10),
    Buffer.from([5, 0, 0, 0]),
    Buffer.from([0, 13, 17]),
    field("us_english", 30),
    Buffer.from([1]),
    Buffer.alloc(2),
    Buffer.alloc(1),
    Buffer.alloc(10),
    field("utf8", 30),
    Buffer.from([1]),
    field(String(size), 6),
    Buffer.alloc(4),
    // What we can do: everything old, and nothing that has to be asked for.
    Buffer.from(
      [0xe2, 32, 0, 1, 14, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x06, 2, 14, ...new Array(14).fill(0)].slice(0, 35),
    ),
  ]);

type Told = { errors: { number: number; text: string }[]; accepted: boolean };
/** Reads the messages of an answer. Rows are not looked at. */
function readAnswer(bytes: Buffer): Told {
  const told: Told = { errors: [], accepted: false };
  for (let at = 0; at < bytes.length; ) {
    const token = bytes[at]!;
    if (token === 0xfd || token === 0xfe || token === 0xff) at += 9;
    else if (token === 0x79) at += 5;
    else if ([0xaa, 0xab, 0xad, 0xe2, 0xe3, 0xe5, 0xee, 0xec, 0xa9, 0xae, 0x20, 0x22, 0x65].includes(token)) {
      const length = bytes.readUInt16LE(at + 1);
      const body = bytes.subarray(at + 3, at + 3 + length);
      if (token === 0xad) told.accepted = body[0] === 5;
      if (token === 0xe5) {
        const [number, grade, state] = [body.readUInt32LE(0), body[5]!, body[6]!];
        const text = 7 + state + 1 + 2;
        const long = body.readUInt16LE(text);
        if (grade > 10)
          told.errors.push({
            number,
            text: body
              .subarray(text + 2, text + 2 + long)
              .toString("utf8")
              .trim(),
          });
      }
      at += 3 + length;
    } else break;
  }
  return told;
}
export class AseError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}
async function session(socket: Socket, login: { user: string; password: string; database: string }): Promise<Sql> {
  let waiting: { done(bytes: Buffer): void; fail(error: Error): void } | undefined;
  let [raw, answer]: [Buffer, Buffer[]] = [Buffer.alloc(0), []];
  const stop = (error: Error) => {
    waiting?.fail(error);
    waiting = undefined;
  };
  socket.on("error", stop);
  socket.on("close", () => stop(Object.assign(new Error("The connection was closed."), { code: "ECONNRESET" })));
  socket.setTimeout(30_000, () => socket.destroy(Object.assign(new Error("No answer."), { code: "ETIMEDOUT" })));
  socket.on("data", (chunk: Buffer) => {
    raw = Buffer.concat([raw, chunk]);
    while (raw.length >= 8 && raw.length >= raw.readUInt16BE(2)) {
      const length = raw.readUInt16BE(2);
      const last = raw[1]! & 1;
      answer.push(raw.subarray(8, length));
      raw = raw.subarray(length);
      if (!last) continue;
      const whole = Buffer.concat(answer);
      answer = [];
      waiting?.done(whole);
      waiting = undefined;
    }
  });
  const send = async (type: number, body: Buffer) => {
    const reply = new Promise<Buffer>((done, fail) => {
      waiting = { done, fail };
    });
    for (let at = 0; at === 0 || at < body.length; at += size - 8) {
      const part = body.subarray(at, at + size - 8);
      const head = Buffer.from([type, at + size - 8 >= body.length ? 1 : 0, 0, 0, 0, 0, 0, 0]);
      head.writeUInt16BE(part.length + 8, 2);
      socket.write(Buffer.concat([head, part]));
    }
    const told = readAnswer(await reply);
    const [first] = told.errors;
    if (first) throw new AseError(first.number, first.text);
    return told;
  };
  const { accepted } = await send(packet.login, loginRecord(login.user, login.password));
  if (!accepted) throw new AseError(4002, "Login failed.");
  const run = async (text: string) => {
    await send(packet.query, latin(text));
    return [];
  };
  if (login.database) await run(`use ${login.database}`);
  return { run, close: async () => void socket.end() };
}

export function aseConnection(settings: ConnectionSettings<"sap-ase">, _send: Fetch, reach: Reach) {
  const { host, port, user, password } = settings;
  const service = sqlService(
    "SAP ASE",
    { user, password, database: "" },
    async (login) => {
      const at = await reach(host, port);
      const tls = tlsOf(settings, host);
      const socket = tls ? connectTls({ ...at, ...tls }) : connect(at);
      await new Promise<void>((done, fail) => {
        socket.once("error", fail);
        socket.once(tls ? "secureConnect" : "connect", () => done());
        socket.setTimeout(10_000, () => socket.destroy(Object.assign(new Error("No answer."), { code: "ETIMEDOUT" })));
      });
      return session(socket, login);
    },
    (code) => code === "4002",
    "use master",
  );
  return Object.assign(service, { at: { host, port } });
}
type Ase = ReturnType<typeof aseConnection>;

const plain = (text: string) => {
  if (!/^\w{1,30}$/.test(text))
    throw new ProviderError("SAP ASE", 400, "bad_name", `${text.slice(0, 40)} is not a name that SAP ASE takes.`);
  return text;
};
export const aseDynamic = issuing<Ase, "sap-ase">("sap-ase", {
  naming: { length: 28, password: 28 },
  issuer(service, settings) {
    const [database, group] = [plain(settings.database), plain(settings.group)];
    return sqlIssuer(service, settings, {
      database,
      make: ({ name, password }) => [
        `exec master..sp_addlogin ${name}, '${password}', ${database}`,
        `exec sp_adduser ${name}, ${name}, ${group === "public" ? `"public"` : group}`,
      ],
      remove: (name) => [
        `if suser_id('${name}') is not null exec master..sp_locklogin ${name}, 'lock'`,
        `declare @id int select @id = min(spid) from master..sysprocesses where suid = suser_id('${name}')
         while @id is not null begin
           declare @text varchar(40) select @text = 'kill ' + convert(varchar(10), @id) exec (@text)
           select @id = min(spid) from master..sysprocesses where suid = suser_id('${name}') and spid > @id
         end`,
        `if user_id('${name}') is not null exec sp_dropuser ${name}`,
        `if suser_id('${name}') is not null exec master..sp_droplogin ${name}`,
      ],
      fields: ({ name, password }) => ({
        username: name,
        password,
        host: service.at.host,
        port: String(service.at.port),
        database,
      }),
    });
  },
});
