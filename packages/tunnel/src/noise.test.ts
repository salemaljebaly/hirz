import { expect, test } from "bun:test";
import { Handshake, keyPairOf, newKeyPair } from "./noise";

const hex = (text: string) => Buffer.from(text, "hex");
const pair = (first: number) => keyPairOf(Buffer.from(Array.from({ length: 32 }, (_, i) => first + i)));
/** The test vectors that the Go library flynn/noise 1.1.0 publishes. */
const [initiator, responder, askingOnce, answeringOnce] = [pair(0), pair(1), pair(0x20), pair(0x41)];
const later = [
  "0e79035855cdea04bc833d5ff63291042c6e12b0ac55ef2c4096deed1cbac2",
  "c6dbcc2ac8f85338732b71a58f4c3be89bdfa7b2da8a8506ec4f1d2d9299a0",
];
const once = "358072d6365880d1aeea329adf9121383851ed21a28e3b75e965d0d2cd166254";
const back = "64b101b1d0be5a8704bd078f9895001fc03e8e9f9522f188dd128d9846d48466";
test.each([
  ["", "", "", "3f53f25dc2eca97efae6a4a4b847de06", "0f506ffcf6b2781821b24b70b8fad884"],
  ["6e6f74736563726574", "", "", "d05f754c90d580f21b243391fe987af4", "f8f3babbd403b9665488570810b364dd"],
  [
    "",
    "746573745f6d73675f30",
    "746573745f6d73675f31",
    "f076403f2e0cdd201c5aae9d1539c9ad90262eefea9c90a5397b",
    "f12abbcda56565bf3fa3254fe35ad97f3e9d5e25aa296741ec3e",
  ],
])("the messages are those of the specification", (before, said, answered, first, second) => {
  const prologue = hex(before);
  const asks = new Handshake(true, initiator, responder.publicKey, { prologue, ephemeral: askingOnce });
  const answers = new Handshake(false, responder, initiator.publicKey, { prologue, ephemeral: answeringOnce });
  const hello = asks.write(hex(said));
  expect(hello.toString("hex")).toBe(once + first);
  expect(answers.read(hello).toString("hex")).toBe(said);
  const welcome = answers.write(hex(answered));
  expect(welcome.toString("hex")).toBe(back + second);
  expect(asks.read(welcome).toString("hex")).toBe(answered);
  const [a, b] = [asks.finish(), answers.finish()];
  expect(a.seal(Buffer.from("yellowsubmarine")).toString("hex")).toBe(later[0]!);
  expect(b.open(hex(later[0]!)).toString()).toBe("yellowsubmarine");
  expect(b.seal(Buffer.from("submarineyellow")).toString("hex")).toBe(later[1]!);
  expect(a.open(hex(later[1]!)).toString()).toBe("submarineyellow");
});

function joined() {
  const [server, gateway] = [newKeyPair(), newKeyPair()];
  const asks = new Handshake(true, server, gateway.publicKey);
  const answers = new Handshake(false, gateway, server.publicKey);
  answers.read(asks.write());
  asks.read(answers.write());
  return { server, gateway, a: asks.finish(), b: answers.finish() };
}
test("a message that was changed, doubled, left out or moved is refused", () => {
  const changed = joined();
  const sealed = changed.a.seal(Buffer.from("drop nothing"));
  sealed[3]! ^= 1;
  expect(() => changed.b.open(sealed)).toThrow("not from the other side");

  const doubled = joined();
  const pay = doubled.a.seal(Buffer.from("pay"));
  expect(doubled.b.open(pay).toString()).toBe("pay");
  expect(() => doubled.b.open(pay)).toThrow();

  const moved = joined();
  const [, second] = [moved.a.seal(Buffer.from("1")), moved.a.seal(Buffer.from("2"))];
  expect(() => moved.b.open(second!)).toThrow();
  // What one side said does not pass as the word of the other.
  const echo = joined();
  expect(() => echo.a.open(echo.a.seal(Buffer.from("echo")))).toThrow();
});
test("somebody else is neither of the two", () => {
  const { server, gateway } = joined();
  const stranger = newKeyPair();
  const real = new Handshake(false, gateway, server.publicKey);
  expect(() => real.read(new Handshake(true, stranger, gateway.publicKey).write())).toThrow();
  const asks = new Handshake(true, server, gateway.publicKey);
  const other = new Handshake(false, stranger, server.publicKey);
  expect(() => other.read(asks.write())).toThrow();
  expect(() => new Handshake(true, server, Buffer.alloc(32)).write()).toThrow();
});
