import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { contract } from "@hirz/contracts";
import { commandLine } from "../support/cli";
import { kindsOf, moveStory } from "../support/moves";
import { type SyncBench, syncBench } from "../support/syncs";

let bench: SyncBench;
beforeAll(async () => {
  bench = await syncBench();
}, 30_000);
afterAll(() => bench.server.stop());

const files = {
  ".env": "# Shared by all\nHOST=localhost\nURL=http://${HOST}:3000\nPRICE='$${HOST}'\nHOME_DIR=${HOME}/x\n",
  ".env.local": "HOST=127.0.0.1\n",
  ".env.production": 'HOST=shop.example.com\nKEY="line one\\nline two"\n',
  ".env.example": "HOST=\n",
  "apps/api/.env": "PORT=4000\n",
  "apps/api v2/.env.staging": "PORT=5000\n",
  "apps/web/preview.env": "PORT=80\n",
  "broken/.env": "A=1\nthis is nothing\n",
};
const values = {
  "dev:/HOST": "127.0.0.1",
  "dev:/URL": "http://127.0.0.1:3000",
  "dev:/PRICE": "$${HOST}",
  "dev:/HOME_DIR": "${HOME}/x",
  "dev:/apps/api/PORT": "4000",
  "prod:/HOST": "shop.example.com",
  "prod:/KEY": "line one\nline two",
  "staging:/apps/api_v2/PORT": "5000",
  "preview:/apps/web/PORT": "80",
};
const left = [
  "overridden .env .env.local 1",
  "reference dev:/HOME_DIR",
  "skipped-file .env.example",
  "unreadable-file broken/.env 2",
];

test("counts and checksums match on both sides, and a second run changes nothing", async () => {
  const list = Object.entries(files).map(([path, content]) => ({ path, content }));
  const { seen } = await moveStory(bench, "files", { files: list }, undefined, values);
  expect(kindsOf(seen)).toEqual(left);
  expect(seen.renamed).toEqual([{ kind: "folder", from: "/apps/api v2", to: "/apps/api_v2", where: "" }]);
  expect(seen.references).toBe(1);
}, 30_000);

test("the command line takes a folder", async () => {
  const { token } = await bench.boss.call(contract.tokens.create, { body: { name: "Laptop", days: 1 } });
  const cli = commandLine(bench.server.url, { HIRZ_TOKEN: token });
  for (const [path, content] of Object.entries({ ...files, "node_modules/x/.env": "NOT=ours\n", "notes.txt": "hi" })) {
    mkdirSync(dirname(join(cli.folder, "code", path)), { recursive: true });
    writeFileSync(join(cli.folder, "code", path), content);
  }
  writeFileSync(join(cli.folder, "outside.env"), "OUTSIDE=1\n");
  symlinkSync(join(cli.folder, "outside.env"), join(cli.folder, "code", "link.env"));

  const look = await cli.run(["migrate", "code"]);
  expect(look).toMatchObject({ code: 0, problems: "" });
  expect(look.out).toEndWith("Nothing was written. Add --yes to do it.\n");
  expect(look.out).toContain("New project code (code)");
  expect(look.out).toContain("Files that cannot be read");
  for (const word of ["OUTSIDE", "shop.example.com", "line one"]) expect(look.out).not.toContain(word);
  expect((await bench.boss.call(contract.projects.list)).items.map(({ slug }) => slug)).not.toContain("code");

  const done = await cli.json(["migrate", "code", "--yes"]);
  expect(done.environments.every((one: { check: { matches: boolean } }) => one.check.matches)).toBe(true);
  // A second one with the same name would be a mistake.
  const twice = await cli.run(["migrate", "code", "--yes"]);
  expect([twice.code, twice.problems]).toEqual([6, expect.stringContaining("There is a project called code")]);
  const again = await cli.json(["migrate", "code", "--project", "code", "--yes"]);
  expect(again.changes).toEqual([]);

  const some = ["migrate", "code", "--name", "Only", "--only", "prod=live", "--yes"];
  const only = await cli.json(some);
  expect(only.environments).toMatchObject([{ slug: "live", there: 2 }]);
}, 60_000);
