import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { infisicalServer } from "../servers/containers";
import { kindsOf, moveStory } from "../support/moves";
import { type SyncBench, syncBench } from "../support/syncs";

/** Against the real server in a container. */
let bench: SyncBench;
let there: Awaited<ReturnType<typeof infisicalServer>>;
beforeAll(async () => {
  [bench, there] = await Promise.all([syncBench(), infisicalServer()]);
}, 120_000);
afterAll(() => bench.server.stop());

test("counts and checksums match on both sides, and a second run changes nothing", async () => {
  const { api, project } = there;
  const at = (environment: string) => ({ workspaceId: project.id, environment });
  const put = (environment: string, path: string, name: string, secretValue: string, more = {}) =>
    api("POST", `/v3/secrets/raw/${encodeURIComponent(name)}`, {
      ...at(environment),
      secretPath: path,
      secretValue,
      ...more,
    });
  const folder = (environment: string, path: string, name: string) =>
    api("POST", "/v1/folders", { ...at(environment), path, name });
  await folder("dev", "/", "api");
  await folder("dev", "/api", "db");
  await folder("dev", "/", "empty");
  const { workspaceTag: tag } = await api("POST", `/v1/workspace/${project.id}/tags`, {
    slug: "database",
    color: "#ff0000",
  });
  await put("dev", "/", "HOST", "localhost", { secretComment: "Only here" });
  await put("dev", "/", "URL", "http://${HOST}/${dev.api.db.USER}");
  await put("dev", "/", "LOST", "${NOTHING}!");
  await put("dev", "/", "SHELL", "${HOST:-x} $${HOST}");
  await put("dev", "/api/db", "USER", "ada", {
    tagIds: [tag.id],
    secretMetadata: [{ key: "owner", value: "web" }],
    secretReminderRepeatDays: 30,
    secretReminderNote: "Ask Ada",
  });
  await put("dev", "/api/db", "LINES", "one\ntwo");
  await put("prod", "/", "HOST", "shop.example.com");
  await api("POST", "/v1/secret-imports", {
    ...at("prod"),
    path: "/",
    import: { environment: "dev", path: "/api/db" },
  });
  const connection = await bench.connect(there);
  const field = { kind: "infisical" as const, connection: connection.id, field: "project" };
  const { items } = await bench.boss.call(contract.migrations.choices, { body: field });
  expect(items).toEqual([{ value: project.id, label: project.name }]);

  const moved = await moveStory(bench, "infisical", { project: project.id }, there, {
    "dev:/HOST": "localhost",
    "dev:/URL": "http://localhost/ada",
    "dev:/LOST": "${NOTHING}!",
    "dev:/SHELL": "${HOST:-x} $localhost",
    "dev:/api/db/USER": "ada",
    "dev:/api/db/LINES": "one\ntwo",
    "prod:/HOST": "shop.example.com",
  });
  const { seen, project: here } = moved;
  expect(kindsOf(seen)).toContain("reference dev:/SHELL");
  expect(kindsOf(seen)).toContain(`machine ${project.name}`);
  // The other side tells no machine about its policies, whatever the machine may do. The report says so.
  expect(kindsOf(seen).filter((text) => text.startsWith("unread"))).toEqual(["unread policy", "unread rotation"]);
  expect(seen).toMatchObject({ references: 1, tags: ["database"], imports: 1 });
  const { items: folders } = await bench.boss.call(contract.folders.list, {
    project: here,
    query: { environment: "dev" },
  });
  expect(folders.map(({ path }) => path).sort()).toEqual(["/", "/api", "/api/db", "/empty"]);
  const user = await bench.boss.call(contract.secrets.get, {
    project: here,
    name: "USER",
    query: { environment: "dev", path: "/api/db" },
  });
  expect(user).toMatchObject({
    tags: ["database"],
    metadata: { owner: "web" },
    reminder: { everyDays: 30, note: "Ask Ada" },
  });
  const imported = { environment: "prod", reveal: true, resolve: true };
  const all = await bench.boss.call(contract.secrets.list, { project: here, query: imported });
  expect(all.items.map(({ name }) => name).sort()).toEqual(["HOST", "LINES", "USER"]);
}, 120_000);
