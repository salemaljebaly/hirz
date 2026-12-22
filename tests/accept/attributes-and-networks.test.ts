import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { type Client, join, owner, refused, type TestServer, testServer } from "../support/server";

const { organizations, projects, tokens } = contract;
let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
beforeAll(async () => {
  server = await testServer();
  boss = await owner(server, "Boss");
}, 30_000);
afterAll(() => server.stop());
const code = async (work: Promise<unknown>) => (await refused(work)).code;

test("only allowed networks get in: IPv4, IPv6 and mapped addresses, and a forged header changes nothing", async () => {
  await boss.call(projects.create, { body: { name: "Shop" } });
  const { token } = await boss.call(tokens.create, { body: { name: "Program" } });
  const program: Client = Object.assign(server.client(), { token });
  const from = async (forwarded: string, client: Client = program) => {
    const response = await client.fetch("/v1/projects", { headers: { "x-forwarded-for": forwarded } });
    return response.status;
  };
  const set = (allowedNetworks: string[]) =>
    boss.call(organizations.update, {
      body: { settings: { allowedNetworks } },
      headers: { "x-forwarded-for": boss.address },
    } as never);
  // Whoever writes the list must stay inside it.
  expect(await code(set(["203.0.113.0/24"]))).toBe("protected");
  await set([`${boss.address}/32`, "203.0.113.0/24", "2001:db8:1::/48"]);
  for (const [address, wanted] of [
    ["203.0.113.7", 200],
    ["203.0.114.7", 403],
    ["::ffff:203.0.113.7", 200],
    ["::ffff:cb00:7107", 200],
    ["::ffff:203.0.114.7", 403],
    ["2001:db8:1::5", 200],
    ["2001:DB8:0001:0:0:0:0:5", 200],
    ["2001:db8:2::5", 403],
    // The proxy adds the real address at the end. What stands before it was typed by the caller.
    ["203.0.113.7, 198.51.100.9", 403],
    ["198.51.100.9, 203.0.113.7", 200],
    ["203.0.113.7, garbage", 403],
    ["", 403],
  ] as const)
    expect([address, await from(address)]).toEqual([address, wanted]);
  // It counts for people in a browser too.
  expect(await from("198.51.100.9", boss)).toBe(403);
  const { status } = await fetch(`${server.url}/v1/projects`, {
    headers: { authorization: `Bearer ${token}`, "x-real-ip": "203.0.113.7", forwarded: "for=203.0.113.7" },
  });
  expect(status).toBe(403);
  await set([]);
  expect(await from("198.51.100.9")).toBe(200);
});

test("changing an attribute changes access on the next request", async () => {
  await boss.call(organizations.createRole, {
    body: {
      scope: "project",
      slug: "own-team",
      name: "Own team",
      rules: [
        { effect: "allow", actions: ["project.read"] },
        { effect: "allow", actions: ["secrets.list", "secrets.read"], paths: ["/${team}/**"] },
      ],
    },
  });
  const kim = await join(server, boss, "Kim");
  await boss.call(projects.grant, {
    project: "shop",
    body: { principal: { kind: "user", id: kim.person.id }, role: "own-team" },
  });
  for (const path of ["/red", "/blue"])
    await boss.call(contract.secrets.write, {
      project: "shop",
      body: { environment: "dev", path, secrets: [{ name: "KEY", value: `of ${path}` }] },
    });
  const { items } = await boss.call(organizations.members, { query: { search: "kim" } });
  const give = (attributes: Record<string, string>) =>
    boss.call(organizations.updateMember, { member: items[0]!.id, body: { attributes } });
  const read = async (path: string) => {
    const { items } = await kim.call(contract.secrets.list, {
      project: "shop",
      query: { environment: "dev", path, reveal: true },
    });
    return items.map((s) => s.value);
  };
  const may = async (path: string) => (await read(path).catch(() => [])).length > 0;
  expect([await may("/red"), await may("/blue")]).toEqual([false, false]);
  await give({ team: "red" });
  expect([await may("/red"), await may("/blue")]).toEqual([true, false]);
  await give({ team: "blue" });
  expect([await may("/red"), await may("/blue")]).toEqual([false, true]);
  // An attribute is a value, never a pattern.
  for (const team of ["*", "**", "red/../blue", "{red,blue}", ""]) {
    await give({ team });
    expect([team, await may("/red"), await may("/blue")]).toEqual([team, false, false]);
  }
});
