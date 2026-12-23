import { createSocket } from "node:dgram";
import { type AddressInfo, createServer } from "node:net";

const types: Record<number, "A" | "CNAME" | "TXT"> = { 1: "A", 5: "CNAME", 16: "TXT" };
type Type = (typeof types)[number];
const labels = (name: string) =>
  Buffer.concat([...name.split(".").map((one) => Buffer.from([one.length, ...Buffer.from(one)])), Buffer.from([0])]);
const written: Record<Type, (value: string) => Buffer> = {
  A: (value) => Buffer.from(value.split(".").map(Number)),
  CNAME: labels,
  TXT: (value) => Buffer.from([value.length, ...Buffer.from(value)]),
};

/** A name server for every name of a test. What stands in it is changed directly, or by the stand-ins of DNS services. */
export async function dnsServer(host = "127.0.0.1") {
  const records = new Map<string, string[]>();
  const at = (name: string, type: Type) => `${type} ${name.toLowerCase()}`;
  const has = (name: string) => [...records.keys()].some((key) => key.endsWith(` ${name.toLowerCase()}`));
  const reply = (asked: Buffer) => {
    const parts: string[] = [];
    let end = 12;
    for (; asked[end]; end += asked[end]! + 1) parts.push(asked.toString("latin1", end + 1, end + 1 + asked[end]!));
    const question = asked.subarray(12, end + 5);
    const type = types[asked.readUInt16BE(end + 1)];
    const found: { name: string; type: Type; value: string }[] = [];
    let name = parts.join(".");
    // It follows an alias, as every server that people ask does.
    for (let hops = 0; type && hops < 8; hops++) {
      const alias = type === "CNAME" ? undefined : records.get(at(name, "CNAME"))?.[0];
      if (!alias) break;
      found.push({ name, type: "CNAME", value: alias });
      name = alias;
    }
    if (type) for (const value of records.get(at(name, type)) ?? []) found.push({ name, type, value });
    const body = found.map((one) => {
      const data = written[one.type](one.value);
      const head = Buffer.alloc(10);
      head.writeUInt16BE({ A: 1, CNAME: 5, TXT: 16 }[one.type], 0);
      head.writeUInt16BE(1, 2);
      head.writeUInt16BE(data.length, 8);
      return Buffer.concat([labels(one.name), head, data]);
    });
    const known = found.length || has(name);
    const head = Buffer.from([asked[0]!, asked[1]!, 0x81, known ? 0x80 : 0x83, 0, 1, 0, found.length, 0, 0, 0, 0]);
    return Buffer.concat([head, question, ...body]);
  };
  const stream = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.on("data", (asked) => {
      const said = reply((asked as Buffer).subarray(2));
      socket.write(Buffer.concat([Buffer.from([said.length >> 8, said.length & 255]), said]));
    });
  });
  await new Promise<void>((done) => stream.listen(0, host, done));
  const { port } = stream.address() as AddressInfo;
  const packets = createSocket("udp4");
  packets.on("message", (asked, from) => packets.send(reply(asked), from.port, from.address));
  await new Promise<void>((done) => packets.bind(port, host, done));
  return {
    address: `${host}:${port}`,
    records,
    get: (name: string, type: Type) => records.get(at(name, type)) ?? [],
    set(name: string, type: Type, values: string[]) {
      if (values.length) records.set(at(name, type), values);
      else records.delete(at(name, type));
    },
    stop() {
      stream.close();
      packets.close();
    },
  };
}
export type DnsServer = Awaited<ReturnType<typeof dnsServer>>;
