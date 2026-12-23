import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { createApi } from "../../apps/api/src/app";
import { listen } from "../../apps/api/src/listen";
import { Client, join, owner, refused, type TestServer, testServer } from "../support/server";

/**
 * A folder that was read a moment ago is answered from memory. Whatever could
 * change the answer is tried here, and each time the server has to say the same
 * as one that has just started and remembers nothing.
 */
const { secrets, folders, projects } = contract;
const at = { project: "shop" };
let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
let mona: Awaited<ReturnType<typeof join>>;
const questions = [
  { environment: "prod", path: "/app", reveal: true, resolve: true },
  { environment: "prod", path: "/app", reveal: true },
  { environment: "prod", path: "/", recursive: true },
  { environment: "prod", path: "/app", reveal: true, resolve: true, personal: true },
  { environment: "prod", path: "/app", reveal: true, resolve: true, tag: "hot" },
] as const;

const ask = async (who: Client, url: string) => {
  const other = Object.assign(new Client(url, who.origin), { cookies: who.cookies, token: who.token });
  const answers = [];
  for (const query of questions)
    answers.push(
      await other.call(secrets.list, { ...at, query }).catch((error: Error) => error.message.replace(/ \(.*/, "")),
    );
  return answers;
};
/** What everybody is told now, after it was compared with a server that has just started. */
const same = async () => {
  const fresh = listen(server.services, createApi(server.services).http, 0);
  try {
    const all = [];
    for (const who of [boss, mona]) {
      const now = await ask(who, server.url);
      expect(now).toEqual(await ask(who, `http://localhost:${fresh.port}`));
      // The second time comes from memory.
      expect(await ask(who, server.url)).toEqual(now);
      all.push(now);
    }
    return JSON.stringify(all);
  } finally {
    await fresh.stop(true);
  }
};
const write = (environment: string, path: string, list: object[], personal = false) =>
  boss.call(secrets.write, { ...at, body: { environment, path, personal, secrets: list as never } });

beforeAll(async () => {
  server = await testServer();
  boss = await owner(server, "Boss");
  await boss.call(projects.create, { body: { name: "Shop" } });
  mona = await join(server, boss, "Mona");
  for (const [environment, path] of [
    ["prod", "/app"],
    ["prod", "/other"],
    ["staging", "/shared"],
  ] as const)
    await boss.call(folders.create, { ...at, body: { environment, path } });
  await boss.call(secrets.createTag, { ...at, body: { name: "hot" } });
  await write("staging", "/shared", [{ name: "HOST", value: "one.internal" }]);
  await write("prod", "/other", [{ name: "PORT", value: "1" }]);
  await write("prod", "/app", [
    { name: "URL", value: "${staging.shared.HOST}:${prod.other.PORT}" },
    { name: "KEY", value: "first", tags: ["hot"] },
    { name: "GONE", value: "x" },
  ]);
  await grant([{ effect: "allow", actions: ["project.read", "secrets.*"] }]);
}, 60_000);
afterAll(() => server.stop());
let given: string | undefined;
/** Mona may do this and nothing else. */
const grant = async (rules: object[]) => {
  if (given) await boss.call(projects.revoke, { ...at, grant: given });
  const body = { principal: { kind: "user" as const, id: mona.person.id }, rules: rules as never };
  given = (await boss.call(projects.grant, { ...at, body })).id;
};

const in_ = (path: string, environment = "prod") => ({ environment, path });
const changes: [string, () => Promise<unknown>][] = [
  ["a value", () => write("prod", "/app", [{ name: "KEY", value: "second" }])],
  ["a comment", () => write("prod", "/app", [{ name: "KEY", comment: "for the shop" }])],
  ["a tag", () => write("prod", "/app", [{ name: "GONE", tags: ["hot"] }])],
  ["a reminder", () => write("prod", "/app", [{ name: "KEY", reminder: { everyDays: 5 } }])],
  ["a new name", () => write("prod", "/app", [{ name: "KEY", newName: "TOKEN" }])],
  ["a secret that goes", () => boss.call(secrets.delete, { ...at, body: { ...in_("/app"), names: ["GONE"] } })],
  [
    "a value in another environment that one refers to",
    () => write("staging", "/shared", [{ name: "HOST", value: "two" }]),
  ],
  ["a value in another folder that one refers to", () => write("prod", "/other", [{ name: "PORT", value: "2" }])],
  [
    "an import",
    () => boss.call(folders.setImports, { ...at, body: { ...in_("/app"), imports: [in_("/shared", "staging")] } }),
  ],
  ["a new secret in an imported folder", () => write("staging", "/shared", [{ name: "NEW", value: "n" }])],
  ["a personal value", () => write("prod", "/app", [{ name: "TOKEN", value: "only mine" }], true)],
  [
    "an older version",
    () => boss.call(secrets.restore, { ...at, name: "TOKEN", body: { ...in_("/app"), version: 1 } }),
  ],
  ["rights that are taken away", () => grant([{ effect: "allow", actions: ["project.read", "secrets.list"] }])],
  [
    "rights for some of it",
    () => grant([{ effect: "allow", actions: ["project.read", "secrets.*"], environments: ["prod"] }]),
  ],
  [
    "a rule about a tag",
    () =>
      grant([
        { effect: "allow", actions: ["project.read", "secrets.*"] },
        { effect: "deny", actions: ["secrets.*"], tags: ["hot"] },
      ]),
  ],
  ["an import that goes", () => boss.call(folders.setImports, { ...at, body: { ...in_("/app"), imports: [] } })],
  // Late, because nothing resolves any more once what others refer to has left.
  [
    "a secret that moves here",
    () => boss.call(secrets.move, { ...at, body: { ...in_("/other"), names: ["PORT"], to: in_("/app") } }),
  ],
  ["a folder that goes", () => boss.call(folders.delete, { ...at, body: in_("/app") })],
];

test("whatever changes, the next answer has it", async () => {
  let before = await same();
  for (const [what, change] of changes) {
    await change();
    const now = await same();
    expect({ what, changed: now !== before }).toEqual({ what, changed: true });
    before = now;
  }
}, 60_000);
test("a change that is taken back in the middle leaves nothing behind", async () => {
  const before = await same();
  // One of the two is refused, so neither is written.
  await refused(
    write("prod", "/other", [
      { name: "FINE", value: "1" },
      { name: "FINE", value: "2", version: 9 },
    ]),
  );
  expect(await same()).toBe(before);
});
test("twenty writers and twenty readers: nobody reads something older than what was already confirmed", async () => {
  await boss.call(folders.create, { ...at, body: in_("/race") });
  await write("prod", "/race", [{ name: "N", value: "0" }]);
  let confirmed = 0;
  let writing = true;
  const read = async () => {
    while (writing) {
      const least = confirmed;
      const { items } = await boss.call(secrets.list, {
        ...at,
        query: { ...in_("/race"), reveal: true, resolve: true },
      });
      expect(Number(items[0]!.value)).toBeGreaterThanOrEqual(least);
    }
  };
  const readers = Array.from({ length: 20 }, read);
  for (let n = 1; n <= 60; n++) {
    await write("prod", "/race", [{ name: "N", value: String(n) }]);
    confirmed = n;
  }
  writing = false;
  await Promise.all(readers);
}, 60_000);
test("reading writes down when a secret was read last, and is no change itself", async () => {
  const stamp = async () =>
    (await server.services.system.execute("select sum(stamp)::int as n from environments")).rows[0]!.n;
  const before = await stamp();
  await server.services.system.execute("update secrets set last_read_at = now()");
  expect(await stamp()).toBe(before);
});
