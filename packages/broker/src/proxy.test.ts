import { expect, test } from "bun:test";
import { readRule } from "@hirz/tunnel";
import { newIdentity } from "./identity";
import { type Source, startProxy } from "./proxy";

const source = { hello: async () => {}, report: async () => {} } as unknown as Source;
async function proxy(options: { rules?: string[]; extra?: string[] }) {
  const { rules = [], extra = [] } = options;
  const made = startProxy({
    ...{ ...(await newIdentity()), source, port: 0, hostname: "127.0.0.1", log: () => {} },
    ...{ rules: rules.map(readRule), extra: extra.map(readRule) },
  });
  await made.ready;
  const goes = (host: string, unnamed = false) =>
    made.address({ host, port: 443 }, unnamed).then(
      () => true,
      () => false,
    );
  return { goes, stop: made.stop };
}

test("where a proxy goes: private networks only when somebody named the place", async () => {
  const usual = await proxy({});
  expect(await usual.goes("10.0.0.5")).toBe(true);
  expect(await usual.goes("10.0.0.5", true)).toBe(false);
  expect(await usual.goes("1.1.1.1", true)).toBe(true);
  for (const never of ["127.0.0.1", "169.254.169.254", "::1"]) expect(await usual.goes(never)).toBe(false);

  const internet = await proxy({ rules: ["internet", "10.0.0.5:443"] });
  expect(await internet.goes("1.1.1.1")).toBe(true);
  expect(await internet.goes("10.0.0.5")).toBe(true);
  expect(await internet.goes("10.0.0.6")).toBe(false);

  const more = await proxy({ extra: ["127.0.0.1"] });
  expect(await more.goes("127.0.0.1", true)).toBe(true);
  expect(await more.goes("1.1.1.1")).toBe(true);
  await Promise.all([usual, internet, more].map(({ stop }) => stop()));
});
