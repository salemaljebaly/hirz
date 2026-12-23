import { afterAll, beforeAll, test } from "bun:test";
import { credentialBench } from "../support/credential-story";
import { credentialServices, type KeyService } from "../support/services/credentials";

let bench: Awaited<ReturnType<typeof credentialBench>>;
beforeAll(async () => {
  bench = await credentialBench();
}, 60_000);
afterAll(() => bench?.stop());

const all: [string, () => KeyService][] = Object.entries(credentialServices);
test.each(all.filter(([, make]) => make().dynamic))(
  "%s: a credential for a while, and nothing left over",
  async (_, make) => {
    await bench.leases(make());
  },
  60_000,
);

test("a token that nobody can take back is honest about it", async () => {
  const google = credentialServices.google!() as KeyService;
  await bench.outlasts({
    ...google,
    dynamic: { kind: "gcp-iam", settings: { account: "robot@shop.iam.gserviceaccount.com" } },
  });
});
