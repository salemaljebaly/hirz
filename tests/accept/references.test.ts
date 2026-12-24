import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { fillReferences } from "../../apps/web/lib/docs/references";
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

const { secrets, projects, organizations } = contract;
const put = (environment: string, path: string, values: Record<string, string>, who: Client = me) =>
  who.call(secrets.write, {
    project,
    body: {
      environment,
      path,
      secrets: Object.entries(values).map(([name, value]) => ({ name, value })),
    },
  });
const get = async (environment: string, path: string, name: string, who: Client = me) =>
  (
    await who.call(secrets.get, {
      project,
      name,
      query: { environment, path, reveal: "true", resolve: "true" },
    })
  ).value;

test("references are filled in within a folder, across folders and across environments", async () => {
  await put("prod", "/api/db", { "HOST.NAME": "db.example.com", PORT: "5432" });
  await put("dev", "/", {
    USER: "app",
    URL: "postgres://${USER}@${prod.api.db.HOST.NAME}:${prod.api.db.PORT}/x",
    LITERAL: "$${USER} costs $5",
  });
  expect(await get("dev", "/", "URL")).toBe("postgres://app@db.example.com:5432/x");
  expect(await get("dev", "/", "LITERAL")).toBe("${USER} costs $5");
  const raw = await me.call(secrets.get, {
    project,
    name: "URL",
    query: { environment: "dev", path: "/", reveal: "true" },
  });
  expect(raw.value).toContain("${USER}");
});

test("a reference to a secret the reader may not read answers 403, never the value", async () => {
  await put("prod", "/", { CARD: "canary-prod-only" });
  await put("dev", "/", { LINK: "see ${prod.CARD}" });
  const dev = await join(server, me, "Dev");
  await me.call(organizations.createRole, {
    body: {
      scope: "project",
      slug: "dev-only",
      name: "Dev only",
      rules: [{ effect: "allow", actions: ["project.read", "secrets.*"], environments: ["dev"] }],
    },
  });
  await me.call(projects.grant, {
    project,
    body: { principal: { kind: "user", id: dev.person.id }, role: "dev-only" },
  });
  const no = await refused(get("dev", "/", "LINK", dev));
  expect(no.status).toBe(403);
  expect(JSON.stringify(no) + no.message).not.toContain("canary-prod-only");
  expect(await get("dev", "/", "URL", dev).catch((e) => e.status)).toBe(403);
  expect(await get("dev", "/", "LITERAL", dev)).toContain("costs");
});

test("a reference loop is refused with the path of the loop", async () => {
  await put("dev", "/loop", { A: "${B}" });
  await put("dev", "/loop", { B: "${C}" });
  const no = await refused(put("dev", "/loop", { C: "x${dev.loop.A}" }));
  expect(no).toMatchObject({ status: 422, code: "reference_loop" });
  expect(no.details.loop).toEqual(["dev/loop/C", "dev/loop/A", "dev/loop/B", "dev/loop/C"]);
  expect((await refused(put("dev", "/loop", { SELF: "${SELF}" }))).code).toBe("reference_loop");
  // Nothing of the refused write stays behind.
  expect((await refused(get("dev", "/loop", "C"))).status).toBe(404);
});

test("a missing reference is an error that names it", async () => {
  await put("dev", "/", { BROKEN: "${NOT_THERE}" });
  expect((await refused(get("dev", "/", "BROKEN"))).message).toContain("NOT_THERE");
});

test("the documentation fills in references as the server does", async () => {
  const here = { NAME: "app", LINK: "${NAME}/${staging.shared.URL}", TEXT: "$${NAME} $5 ${", LAST: "${LINK}${NAME}" };
  await put("staging", "/shared", { URL: "https://api" });
  await put("dev", "/docs", here);
  const text = Object.entries(here)
    .map(([name, value]) => `${name}=${value}`)
    .join("\n");
  const shown = fillReferences(text, { "staging.shared.URL": "https://api" });
  expect(shown).toHaveLength(4);
  for (const one of shown) {
    const value = (await get("dev", "/docs", one.name)) ?? "";
    expect(one).toEqual({ name: one.name, value });
  }
});
