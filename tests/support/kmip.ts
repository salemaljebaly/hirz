import { connect, type TLSSocket } from "node:tls";
import {
  decode,
  encode,
  enumeration,
  Fields,
  type Item,
  integer,
  Messages,
  type Operation,
  operations,
  reasons,
  structure,
  tags,
  text,
} from "@hirz/kmip";

/** Speaks the protocol as we write it ourselves, to say what a well-behaved library never would. */
export class Wire {
  #messages = new Messages(2 ** 24);
  #waiting: ((answer: Item | undefined) => void)[] = [];
  private constructor(readonly socket: TLSSocket) {
    socket.on("data", (part: Buffer) => {
      for (const one of this.#messages.add(part)) this.#waiting.shift()?.(decode(one));
    });
    socket.on("close", () => {
      for (const waiting of this.#waiting) waiting(undefined);
    });
  }
  static open(port: number, files: { certificate?: string; key?: string | null; authority: string }): Promise<Wire> {
    return new Promise((resolve, reject) => {
      const socket = connect({
        ...{ host: "localhost", port, ca: files.authority },
        ...(files.certificate && { cert: files.certificate, key: files.key! }),
      });
      socket.once("error", reject);
      // With TLS 1.3 a refusal comes after the handshake, so only an answer proves that we are in.
      socket.once("close", () => reject(new Error("closed")));
      const wire = new Wire(socket);
      socket.once("secureConnect", () => wire.ask([["query", []]]).then(() => resolve(wire), reject));
    });
  }
  send(bytes: Buffer): Promise<Item | undefined> {
    return new Promise((resolve) => {
      if (this.socket.closed || this.socket.readableEnded) return resolve(undefined);
      this.#waiting.push(resolve);
      this.socket.write(bytes);
    });
  }
  /** One message with some operations in it. Answers with what became of each. */
  async ask(items: [Operation, Item[]][], { version = [1, 4], header = [] as Item[] } = {}) {
    const request = structure(
      "requestMessage",
      structure(
        "requestHeader",
        structure(
          "protocolVersion",
          integer("protocolVersionMajor", version[0]!),
          integer("protocolVersionMinor", version[1]!),
        ),
        ...header,
        integer("batchCount", items.length),
      ),
      ...items.map(([name, payload]) =>
        structure("batchItem", enumeration("operation", operations[name]), structure("requestPayload", ...payload)),
      ),
    );
    const answer = await this.send(encode(request));
    if (!answer) throw new Error("closed");
    return new Fields(answer).all("batchItem").map((one) => {
      const item = new Fields(one);
      const reason = item.enumeration("resultReason");
      return {
        refused: Object.entries(reasons).find(([, number]) => number === reason)?.[0],
        message: item.text("resultMessage"),
        payload: item.in("responsePayload"),
      };
    });
  }
  async one(name: Operation, payload: Item[] = []) {
    return (await this.ask([[name, payload]]))[0]!;
  }
  /** A new key that is active. */
  async key(...more: Item[]) {
    const [made] = await this.ask([
      ["create", [...aes, ...more]],
      ["activate", []],
    ]);
    return made!.payload.text("uniqueIdentifier")!;
  }
}
export const uid = (id: string) => text("uniqueIdentifier", id);
export const attribute = (name: string, value: Item) =>
  structure("attribute", text("attributeName", name), { ...value, tag: tags.attributeValue });
export const aes = [
  enumeration("objectType", 2),
  structure(
    "templateAttribute",
    attribute("Cryptographic Algorithm", enumeration("cryptographicAlgorithm", 3)),
    attribute("Cryptographic Length", integer("cryptographicLength", 256)),
  ),
];
