import { chmodSync, rmSync } from "node:fs";
import { createServer, type Http2Server, type ServerHttp2Stream } from "node:http2";

/** The little of protobuf that the plugins of Kubernetes speak: numbers, texts and messages inside messages. */
export type Field = { number: number; value: Uint8Array | number };
export function decode(bytes: Uint8Array): Field[] {
  const fields: Field[] = [];
  let at = 0;
  const number = () => {
    let value = 0;
    for (let shift = 1; ; shift *= 128) {
      const byte = bytes[at++];
      if (byte === undefined || shift > 2 ** 49) throw new Error("This message ends too early.");
      value += (byte & 127) * shift;
      if (byte < 128) return value;
    }
  };
  while (at < bytes.length) {
    const tag = number();
    const kind = tag % 8;
    if (kind === 0) fields.push({ number: Math.floor(tag / 8), value: number() });
    else if (kind === 2) {
      const length = number();
      if (at + length > bytes.length) throw new Error("This message ends too early.");
      fields.push({ number: Math.floor(tag / 8), value: bytes.subarray(at, at + length) });
      at += length;
    } else throw new Error("This message has a field of another kind.");
  }
  return fields;
}
const varint = (value: number) => {
  const bytes: number[] = [];
  for (; value > 127; value = Math.floor(value / 128)) bytes.push((value % 128) | 128);
  return Buffer.from([...bytes, value]);
};
export type Out = [number: number, value: number | string | Uint8Array | Out[]];
export const encode = (fields: Out[]): Buffer =>
  Buffer.concat(
    fields.flatMap(([number, value]) => {
      if (typeof value === "number") return [varint(number * 8), varint(value)];
      const bytes = Array.isArray(value) ? encode(value) : Buffer.from(value as string);
      return [varint(number * 8 + 2), varint(bytes.length), bytes];
    }),
  );

export type Method = (request: Uint8Array) => Promise<Buffer>;
export class CallFailed extends Error {
  constructor(
    message: string,
    /** One of the codes of gRPC. */
    readonly code = 2,
  ) {
    super(message);
  }
}
/** Answers calls of gRPC with one question and one answer, on a socket of this machine. */
export function serveCalls(socket: string, methods: Record<string, Method>): Promise<Http2Server> {
  const server = createServer();
  server.on("stream", (stream: ServerHttp2Stream, headers) => {
    stream.on("error", () => {});
    const parts: Buffer[] = [];
    let size = 0;
    stream.on("data", (part: Buffer) => {
      size += part.length;
      if (size > 4 * 1024 * 1024) stream.close();
      else parts.push(part);
    });
    stream.on("end", async () => {
      let answer: Buffer | undefined;
      let code = 0;
      let message = "";
      try {
        const method = methods[String(headers[":path"])];
        if (!method) throw new CallFailed("There is no such call.", 12);
        const frame = Buffer.concat(parts);
        if (frame.length < 5 || frame[0] !== 0 || frame.readUInt32BE(1) !== frame.length - 5)
          throw new CallFailed("This is no plain message.", 12);
        answer = await method(frame.subarray(5));
      } catch (error) {
        code = error instanceof CallFailed ? error.code : 13;
        message = error instanceof CallFailed ? error.message : "Something went wrong.";
        if (!(error instanceof CallFailed)) console.error(error);
      }
      if (stream.closed || stream.destroyed) return;
      stream.respond({ ":status": 200, "content-type": "application/grpc" }, { waitForTrailers: true });
      stream.on("wantTrailers", () =>
        stream.sendTrailers({
          "grpc-status": String(code),
          ...(message && { "grpc-message": encodeURIComponent(message) }),
        }),
      );
      if (!answer) return stream.end();
      const head = Buffer.alloc(5);
      head.writeUInt32BE(answer.length, 1);
      stream.end(Buffer.concat([head, answer]));
    });
  });
  rmSync(socket, { force: true });
  return new Promise((done, failed) => {
    server.once("error", failed);
    server.listen(socket, () => {
      chmodSync(socket, 0o600);
      done(server);
    });
  });
}
