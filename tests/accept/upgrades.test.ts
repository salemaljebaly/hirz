import { afterAll, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { testDatabaseUrl } from "@hirz/config";
import { contract } from "@hirz/contracts";
import { migrateDatabase } from "@hirz/db";
import { testDatabase } from "@hirz/db/testing";
import { $ } from "bun";
import { Client as Connection } from "pg";
import { until } from "../support/cli";
import { scratch } from "../support/scratch";
import { Client } from "../support/server";

const here = join(import.meta.dir, "../..");
/** Every version that was released, or, before the first one, the state in which plans did not exist yet. */
const tags = (await $`git tag --list ${"v*"} --sort=version:refname`.cwd(here).text()).split("\n").filter(Boolean);
const released = tags.length ? tags : ["6f158bd"];
const databases: string[] = [];
const admin = async (statement: string) => {
  const client = new Connection({ connectionString: testDatabaseUrl() });
  await client.connect();
  await client.query(statement).finally(() => client.end());
};
afterAll(async () => {
  for (const name of databases) await admin(`drop database if exists ${name} with (force)`);
}, 30_000);

const keys = {
  HIRZ_ROOT_KEY: randomBytes(32).toString("hex"),
  HIRZ_SESSION_SECRET: randomBytes(32).toString("hex"),
  LOG_LEVEL: "error",
};
const freePort = () => {
  const server = Bun.serve({ port: 0, fetch: () => new Response() });
  const { port } = server;
  void server.stop(true);
  return port!;
};
/** The API and the worker of one version, from its source. */
async function run(folder: string, database: string) {
  const port = freePort();
  const url = `http://localhost:${port}`;
  const env = {
    PATH: process.env.PATH!,
    HOME: process.env.HOME!,
    ...keys,
    DATABASE_URL: database,
    HIRZ_URL: "http://localhost",
    HIRZ_PORT: String(port),
    HIRZ_WORKER_PORT: "0",
  };
  const said: string[] = [];
  const programs = ["server", "worker"].map((name) => {
    const program = Bun.spawn(["bun", `apps/api/src/${name}.ts`], {
      cwd: folder,
      env,
      stdout: "pipe",
      stderr: "inherit",
    });
    void (async () => {
      for await (const part of program.stdout) said.push(new TextDecoder().decode(part));
    })();
    return program;
  });
  await until(
    () =>
      fetch(`${url}/ready`).then(
        (answer) => answer.ok,
        () => false,
      ),
    90,
  );
  return {
    url,
    said,
    async stop() {
      for (const program of programs) program.kill();
      await Promise.all(programs.map((program) => program.exited));
    },
  };
}
const place = { project: "shop", query: { environment: "dev" } };
/** Writes without a pause and counts what was not confirmed. */
function writers(clients: Client[], letter: string) {
  const [confirmed, refused] = [[] as string[], [] as string[]];
  let running = true;
  const loops = clients.map(async (client, who) => {
    for (let i = 0; running; i++) {
      const name = `${letter}${who}_${i}`;
      await client
        .call(contract.secrets.write, {
          project: "shop",
          body: { environment: "dev", secrets: [{ name, value: name }] },
        })
        .then(
          () => confirmed.push(name),
          (error) => refused.push(String(error)),
        );
    }
  });
  return {
    confirmed,
    refused,
    async stop() {
      running = false;
      await Promise.all(loops);
    },
  };
}
const everything = async (client: Client) =>
  new Map(
    (
      await client.call(contract.secrets.list, { ...place, query: { ...place.query, reveal: true } } as never)
    ).items.map((item) => [item.name, item.value]),
  );

for (const version of released)
  test(`${version} becomes the newest while people write, and still runs on what the newest made of the database`, async () => {
    const folder = scratch(`hirz-${version}`);
    await $`git archive ${version} | tar x -C ${folder}`.cwd(here).quiet();
    await $`bun install --frozen-lockfile --ignore-scripts`.cwd(folder).quiet();
    const name = `test_up_${crypto.randomUUID().slice(0, 8)}`;
    databases.push(name);
    await admin(`create database ${name}`);
    const database = Object.assign(new URL(testDatabaseUrl()), { pathname: `/${name}` }).href;

    const before = await run(folder, database);
    const boss = new Client(before.url, "http://localhost");
    const { email, password } = await boss.signUp("Boss");
    await boss.call(contract.organizations.create, { body: { name: "Home" } });
    await boss.call(contract.projects.create, { body: { name: "Shop" } });
    const old = writers([boss, boss, boss], "OLD");
    await until(() => old.confirmed.length > 30, 30);

    // The newest starts beside it and changes the database under its hands.
    const after = await run(here, database);
    const same = new Client(after.url, "http://localhost");
    await same.signIn(email, password);
    const now = old.confirmed.length;
    const fresh = writers([same, same], "NEW");
    await until(() => fresh.confirmed.length > 30 && old.confirmed.length > now + 30, 30);
    await old.stop();
    await before.stop();
    await fresh.stop();
    expect({ old: old.refused, new: fresh.refused }).toEqual({ old: [], new: [] });
    const all = await everything(same);
    expect([...old.confirmed, ...fresh.confirmed].filter((one) => all.get(one) !== one)).toEqual([]);

    // Back to the version from before, on the database of the newest.
    await after.stop();
    const again = await run(folder, database);
    const back = new Client(again.url, "http://localhost");
    await back.signIn(email, password);
    expect(await everything(back)).toEqual(all);
    await back.call(contract.secrets.write, {
      project: "shop",
      body: { environment: "dev", secrets: [{ name: "BACK", value: "here" }] },
    });
    expect((await everything(back)).get("BACK")).toBe("here");
    await again.stop();
  }, 200_000);

test("a server that starts again waits for nobody, and an older one leaves the database as it is", async () => {
  const db = await testDatabase();
  const busy = new Connection({ connectionString: db.url });
  await busy.connect();
  try {
    await busy.query("begin; select * from organizations; select * from secrets");
    const from = Date.now();
    await migrateDatabase(db.url);
    expect(Date.now() - from).toBeLessThan(900);
    // A newer version was here: it left its mark, and a table that this one knows nothing about.
    await busy.query("commit");
    await db.admin(
      `create table later (id int); comment on function current_org() is '{"version":"99.0.0","migrations":999,"mark":"x"}'`,
    );
    await migrateDatabase(db.url);
    const { rows } = await busy.query("select has_table_privilege('hirz_app', 'later', 'select') as open");
    expect(rows).toEqual([{ open: false }]);
  } finally {
    await busy.end();
    await db.drop();
  }
});

test("rights that change give way to those who work", async () => {
  const db = await testDatabase();
  const busy = new Connection({ connectionString: db.url });
  await busy.connect();
  try {
    await db.admin("comment on function current_org() is null");
    await busy.query("begin; select * from organizations");
    const done = migrateDatabase(db.url);
    await Bun.sleep(2500);
    // It waits for the one table and holds no other meanwhile.
    const other = new Connection({ connectionString: db.url, query_timeout: 1500 });
    await other.connect();
    await other.query("select * from environments; select * from secrets; select * from audit_events");
    await other.end();
    await busy.query("commit");
    await done;
  } finally {
    await busy.end();
    await db.drop();
  }
}, 30_000);
