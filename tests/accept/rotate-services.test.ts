import { afterAll, beforeAll, test } from "bun:test";
import { credentialBench } from "../support/credential-story";
import { credentialServices, type KeyService } from "../support/services/credentials";

let bench: Awaited<ReturnType<typeof credentialBench>>;
beforeAll(async () => {
  bench = await credentialBench();
}, 60_000);
afterAll(() => bench?.stop());

const all: [string, () => KeyService][] = Object.entries(credentialServices);
test.each(all.filter(([, make]) => make().rotation))(
  "%s: a new one beside the old one, and nothing left over",
  async (_, make) => {
    await bench.rotates(make());
  },
  60_000,
);
