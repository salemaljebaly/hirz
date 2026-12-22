import { expect, test } from "bun:test";
import { slugFor } from "./slug";

const free = async () => false;
test("a name in Arabic gives an address that can be read", async () => {
  expect(await slugFor("المتجر", free)).toBe("almtjr");
  expect(await slugFor("متجر أحمد ٢", free)).toBe("mtjr-ahmd-2");
  expect(await slugFor("Café au lait!", free)).toBe("cafe-au-lait");
});
test("the same name gives the same address, also when no letter is left or it is taken", async () => {
  const taken = async (slug: string) => slug === "shop";
  expect(await slugFor("商店", free)).toMatch(/^[0-9a-f]{6}$/);
  expect(await slugFor("商店", free)).toBe(await slugFor("商店", free));
  expect(await slugFor("Shop", taken)).toMatch(/^shop-[0-9a-f]{6}$/);
  expect(await slugFor("Shop", taken)).toBe(await slugFor("Shop", taken));
});
