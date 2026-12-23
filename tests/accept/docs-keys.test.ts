import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { $, YAML } from "bun";
import { serveKmip } from "../../apps/api/src/modules/kmip/server";
import { type CommandLine, signedIn } from "../support/cli";
import { runGuide, samples } from "../support/guide";
import { owner, type TestServer, testServer } from "../support/server";

let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
let door: Awaited<ReturnType<typeof serveKmip>>;
let cli: CommandLine & { project: { slug: string } };
beforeAll(async () => {
  server = await testServer({ HIRZ_KMIP_PORT: "5696", HIRZ_KMIP_NAMES: "localhost" });
  door = await serveKmip(server.services, 0);
  boss = await owner(server, "Boss");
  cli = await signedIn(server, boss);
}, 60_000);
afterAll(async () => {
  await door.stop();
  await server.stop();
}, 60_000);
const guide = (page: string, part: string) => runGuide(page, { part, folder: cli.folder, env: cli.env });
const file = (name: string) => readFileSync(join(cli.folder, name), "utf8");

test("docs/keys.md: encrypting, signing and a key of your own", async () => {
  const at = { project: cli.project.slug };
  await boss.call(contract.keys.create, { ...at, body: { name: "cards", kind: "aes-256-gcm" } });
  await boss.call(contract.keys.create, { ...at, body: { name: "releases", kind: "ed25519" } });
  writeFileSync(join(cli.folder, "notes.txt"), "Water the plants");
  writeFileSync(join(cli.folder, "card.txt"), "4000 0000 0000 0002");
  writeFileSync(join(cli.folder, "app.tar.gz"), "an archive");
  await guide("docs/keys.md", "");
  expect(file("notes.txt.hirz")).toStartWith("hirz:1:");
  expect(file("notes.txt")).toBe("Water the plants");
  for (const part of ["Encrypting", "Signing", "Your own key"]) await guide("docs/keys.md", part);
  expect(file("card.txt.hirz")).not.toContain("4000");
  expect(file("releases.pem")).toContain("PUBLIC KEY");
}, 60_000);

test("docs/kmip.md: a request keeps the key at home, and the setting for the server is one that it reads", async () => {
  await guide("docs/kmip.md", "When a certificate ends");
  const { items } = await boss.call(contract.kmip.list, { project: cli.project.slug });
  expect(items).toMatchObject([{ name: "orders" }]);
  expect(file("orders.key")).toContain("PRIVATE KEY");

  const [text] = samples("docs/kmip.md", "yaml");
  const extra = join(cli.folder, "docker-compose.override.yml");
  writeFileSync(extra, text!);
  const whole = await $`docker compose -f compose.yaml -f ${extra} config --no-interpolate`.quiet().text();
  const { api } = (YAML.parse(whole) as { services: Record<string, { environment: string[]; ports: object[] }> })
    .services;
  expect(api!.environment).toEqual(
    expect.arrayContaining(["HIRZ_KMIP_PORT=5696", "HIRZ_KMIP_NAMES=kms.internal, 10.0.0.5"]),
  );
  expect(api!.ports).toContainEqual(expect.objectContaining({ host_ip: "10.0.0.5", target: 5696, published: "5696" }));
}, 60_000);
