import { expect, test } from "bun:test";
import { openSealedBox, sealedBox } from "./box";

// Made with libsodium, so this proves that both sides speak the same form.
const made = {
  priv: "80fcb6c76a7f42283b3626cd3e0ff5bb2bef0ec2029a65171e4facba6869eb06",
  pub: "e70f542f9ffb261522bf6b8869d40b1e7fe1e9369cb5637ade2be0236629a449",
  sealed:
    "695e05b7faa2aca55073e21795d138f5631d2cfc09584aedfefcdbfabe0ff03082562ed9952b9eb13a9256fdbaef09cb80240588d56e25db8cc43e1e49ee82c41c6183",
};
const hex = (text: string) => Buffer.from(text, "hex");

test("a sealed box is the one of libsodium", () => {
  expect(openSealedBox(hex(made.priv), hex(made.sealed)).toString()).toBe("سر from libsodium");
  const again = sealedBox(hex(made.pub), "value");
  expect(openSealedBox(hex(made.priv), again).toString()).toBe("value");
  expect(sealedBox(hex(made.pub), "value").equals(again)).toBe(false);
  again[40]! ^= 1;
  expect(() => openSealedBox(hex(made.priv), again)).toThrow();
});
