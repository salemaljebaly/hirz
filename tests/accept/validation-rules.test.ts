import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { type Client, join, owner, refused, type TestServer, testServer } from "../support/server";

let server: TestServer;
let me: Awaited<ReturnType<typeof owner>>;
const project = "shop";
beforeAll(async () => {
  server = await testServer();
  me = await owner(server);
  await me.call(contract.projects.create, { body: { name: "Shop" } });
}, 60_000);
afterAll(() => server.stop());

const { secrets, rules } = contract;
const put = (name: string, value: string, environment = "dev") =>
  me.call(secrets.write, { project, body: { environment, path: "/", secrets: [{ name, value }] } });

test("a slow regular expression cannot block the server for more than 50 ms", async () => {
  await me.call(rules.create, {
    project,
    body: { name: "slow", names: "SLOW_*", rule: { valuePattern: "(a+)+$" } },
  });
  let longest = 0;
  let last = performance.now();
  const beat = setInterval(() => {
    const now = performance.now();
    longest = Math.max(longest, now - last - 5);
    last = now;
  }, 5);
  await refused(put("SLOW_1", `${"a".repeat(19_000)}!`));
  clearInterval(beat);
  expect(longest).toBeLessThan(50);
});

test("length, pattern, prefix and reuse are held where the rule applies, and only there", async () => {
  await me.call(rules.create, {
    project,
    body: {
      name: "stripe",
      environments: ["prod"],
      names: "STRIPE_*",
      rule: { prefix: "sk_live_", minLength: 12 },
    },
  });
  expect((await refused(put("STRIPE_KEY", "sk_test_1", "prod"))).message).toContain("sk_live_");
  await put("STRIPE_KEY", "sk_test_1", "dev");
  await put("STRIPE_KEY", "sk_live_12345", "prod");
  await me.call(rules.create, {
    project,
    body: { name: "names", names: "lower*", rule: { namePattern: "[A-Z_]+" } },
  });
  expect((await refused(put("lower", "x"))).code).toBe("rule_broken");
  await me.call(rules.create, {
    project,
    body: { name: "fresh", names: "FRESH*", rule: { forbidReuse: true } },
  });
  await put("FRESH", "one");
  await put("FRESH", "two");
  expect((await refused(put("FRESH", "one"))).message).toContain("used before");
  expect((await refused(put("FRESH_2", "two"))).code).toBe("rule_broken");
});

test("a refusal never repeats the value", async () => {
  const no = await refused(put("STRIPE_KEY", "canary-rule", "prod"));
  expect(no.message + JSON.stringify(no.details)).not.toContain("canary-rule");
});

test("a pattern that cannot run safely is refused when the rule is made", async () => {
  expect(
    (await refused(me.call(rules.create, { project, body: { name: "x", rule: { valuePattern: "(?=a)b" } } }))).status,
  ).toBe(400);
});
void join;

export type { Client };
