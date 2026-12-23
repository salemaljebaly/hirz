import { expect, test } from "bun:test";
import { callerAddress, inNetworks, isInside } from "./network";

test("IPv4, IPv6 and mapped addresses are matched", () => {
  expect(inNetworks("10.1.2.3", ["10.0.0.0/8"])).toBe(true);
  expect(inNetworks("::ffff:10.1.2.3", ["10.0.0.0/8"])).toBe(true);
  expect(inNetworks("::ffff:0a01:0203", ["10.0.0.0/8"])).toBe(true);
  expect(inNetworks("10.1.2.3", ["::ffff:10.0.0.0/104"])).toBe(true);
  expect(inNetworks("11.1.2.3", ["10.0.0.0/8"])).toBe(false);
  expect(inNetworks("2001:db8::1", ["2001:db8::/32"])).toBe(true);
  expect(inNetworks("2001:db9::1", ["2001:db8::/32", "10.0.0.0/8"])).toBe(false);
  expect(inNetworks("203.0.113.9", ["203.0.113.9"])).toBe(true);
  expect(inNetworks("not an address", ["0.0.0.0/0"])).toBe(false);
});

test("a forged forwarding header changes nothing", () => {
  expect(callerAddress("203.0.113.9", "10.0.0.1", 0)).toBe("203.0.113.9");
  expect(callerAddress("172.16.0.2", "10.0.0.1, 198.51.100.7", 1)).toBe("198.51.100.7");
  expect(callerAddress("172.16.0.2", "10.0.0.1, 198.51.100.7, 172.16.0.3", 2)).toBe("198.51.100.7");
  expect(callerAddress("172.16.0.2", "nonsense", 1)).toBe("172.16.0.2");
});

test("an address inside stays inside, however it is written", () => {
  for (const address of [
    "0:0:0:0:0:ffff:127.0.0.1",
    "0::ffff:7f00:1",
    "0:0:0:0:0:FFFF:a9fe:a9fe",
    "::127.0.0.1",
    "0:0:0:0:0:0:0:1",
    "64:ff9b:1::7f00:1",
    "FEC0::1",
  ])
    expect([address, isInside(address)]).toEqual([address, true]);
  expect(isInside("2606:4700:4700::1111")).toBe(false);
  expect(isInside("::ffff:1.1.1.1")).toBe(false);
});
