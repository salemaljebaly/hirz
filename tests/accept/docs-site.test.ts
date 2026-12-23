import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contract, ErrorBody } from "@hirz/contracts";
import { runRotation } from "../../apps/api/src/modules/rotations/engine";
import { until } from "../support/cli";
import { ask, customer } from "../support/customer";
import { downloads } from "../support/downloads";
import { runGuide, samples } from "../support/guide";
import { matchRepository } from "../support/match";
import { mobileFiles } from "../support/mobile";
import { scratch } from "../support/scratch";
import { appleStandIn } from "../support/services/app-store-connect";
import { doppler } from "../support/services/doppler";
import { type SyncBench, syncBench } from "../support/syncs";

/**
 * The pages about everyday work, run as somebody reads them: in one folder, one
 * after the other. Pages about servers, clusters, agents and libraries run
 * where those are tested, and `bun run docs` says whether any sample was left out.
 */
let bench: SyncBench;
let shop: Awaited<ReturnType<typeof customer>>;
let program: Awaited<ReturnType<typeof downloads>>;
let token = "";
const folder = scratch("hirz-reader");
type Setting = NonNullable<Parameters<typeof runGuide>[1]>;
/** The reader is signed in and stands in a folder that is linked to the project. */
const read = (page: string, more: Setting = {}) => runGuide(page, { folder, ...more });
const saidBy = (steps: Awaited<ReturnType<typeof runGuide>>, part: string) =>
  steps.find(({ step }) => step.includes(part))!.said;

beforeAll(async () => {
  [bench, shop, program] = await Promise.all([syncBench(), customer(), downloads()]);
  token = (await bench.boss.call(contract.tokens.create, { body: { name: "Laptop", days: 1 } })).token;
  await bench.put("/", { API_KEY: "a key" });
}, 120_000);
afterAll(async () => {
  program?.stop();
  await bench?.server.stop();
  await shop?.drop();
});

/** Says yes in the dashboard to each command line that asks. */
function approver() {
  const seen = new Set<string>();
  return (said: string) => {
    for (const [, code] of said.matchAll(/Code\s+(\S+)/g)) {
      if (seen.has(code!)) continue;
      seen.add(code!);
      void (async () => {
        const { id } = await bench.boss.call(contract.devices.find, { code: code! });
        await bench.boss.call(contract.devices.approve, { device: id, body: { days: 7 } });
      })();
    }
  };
}

test("start here: the program is installed, somebody signs in, and an app gets its secrets", async () => {
  const setting = { replace: { ...program.replace() }, hear: approver() };
  const installed = await read("docs/README.md", { ...setting, part: "2. Install the command line" });
  expect(installed[0]!.said).toContain("hirz is in ");
  const here = { "https://hirz.example.com": bench.server.url };
  const steps = await read("docs/README.md", {
    replace: here,
    hear: approver(),
    part: "3. Start your app with the secrets",
    programs: {
      npm: 'echo "npm $* with $API_KEY"',
      hirz: `exec ${folder}/.hirz/bin/hirz "$@"`,
    },
  });
  expect(steps[0]!.said).toContain("npm start with a key");
  expect(JSON.parse(readFileSync(join(folder, ".hirz.json"), "utf8"))).toMatchObject({ project: "shop" });
  const again = await read("docs/command-line.md", { ...setting, replace: { ...setting.replace, ...here } });
  expect(again[0]!.said).toContain("Signed in as Boss");
}, 60_000);

test("work with secrets", async () => {
  await bench.boss.call(contract.secrets.write, {
    project: bench.project,
    body: { environment: "staging", path: "/shared", secrets: [{ name: "API_URL", value: "https://api" }] },
  });
  writeFileSync(join(folder, ".env"), "MAIL_FROM=shop@example.com\n");
  writeFileSync(join(folder, "device.key"), Buffer.from([0, 255, 10]));
  const steps = await read("docs/secrets.md");
  expect(saidBy(steps, "DEVICE_KEY")).toMatch(/\/device\.key\n$/);
  expect(readFileSync(join(folder, "copy.key"))).toEqual(Buffer.from([0, 255, 10]));
  expect(saidBy(steps, "LOG_LEVEL")).toContain("debug");
  expect(JSON.parse(readFileSync(join(folder, "secrets.json"), "utf8"))).toMatchObject({
    DB_PASSWORD: "a long password",
    MAIL_FROM: "shop@example.com",
  });
  const query = { environment: "dev", reveal: true, resolve: true };
  // The page ends by going back to the first change, when there was only one secret.
  const { items } = await bench.boss.call(contract.secrets.list, { project: bench.project, query });
  expect(items.map(({ name }) => name)).toEqual(["API_KEY"]);
}, 60_000);

test("mobile apps", async () => {
  const files = await mobileFiles();
  const app = join(folder, "app");
  mkdirSync(join(app, "android/app"), { recursive: true });
  const put = (name: string, { data }: { data: string }) => writeFileSync(join(app, name), Buffer.from(data, "base64"));
  const { android, ios } = { android: "com.android.application", ios: "com.harborcoffee.shop" };
  writeFileSync(join(app, "android/app/build.gradle.kts"), `plugins { id("${android}") }\n`);
  writeFileSync(
    join(app, "android/key.properties"),
    "storeFile=upload.jks\nstorePassword=store-pass\nkeyAlias=upload\nkeyPassword=store-pass\n",
  );
  put("android/app/upload.jks", await files.keystore("upload.jks", "store-pass", "upload"));
  put("driver.jks", await files.keystore("driver.jks", "driver-pass", "driver"));
  writeFileSync(join(app, "driver-password.txt"), "driver-pass\n");
  // Without a terminal nobody can be asked, so this one has no password.
  const certificate = await files.certificate("AB12CD34EF", 300, "");
  put("distribution.p12", certificate.file);
  put("Shop.mobileprovision", (await files.profile(ios, "AB12CD34EF", 200, certificate)).file);
  put("ShopWidget.mobileprovision", (await files.profile(`${ios}.widget`, "AB12CD34EF", 200, certificate)).file);
  put("play-account.json", await files.playAccount("robot@harbor.iam.gserviceaccount.com"));
  // The team at Apple knows the apps of the page, and the one that is signed here already.
  const apple = await appleStandIn(files);
  bench.road.use({ routes: { "api.appstoreconnect.apple.com": apple.route } });
  const example = "com.example.shop";
  for (const one of [ios, `${ios}.widget`, example, `${example}.widget`]) apple.app(one);
  put(`AuthKey_${apple.keyId}.p8`, apple.key);
  mkdirSync(join(app, "ios/fastlane"), { recursive: true });
  const fastlane = { KEY_ID: apple.keyId, ISSUER_ID: apple.issuer, KEY: apple.key.data };
  const lines = Object.entries(fastlane).map(([name, value]) => `APP_STORE_CONNECT_API_KEY_${name}=${value}\n`);
  writeFileSync(join(app, "ios/fastlane/.env"), lines.join(""));
  const shared = await matchRepository(
    join(folder, "match"),
    "match password",
    { ABCD: certificate },
    { "appstore/AppStore_com.example.shop": await files.profile(example, apple.team, 100, certificate) },
  );
  writeFileSync(join(app, ".hirz.json"), JSON.stringify({ project: bench.project }));
  await bench.put("/", { API_BASE_URL: "https://api.example.com", MAPS_KEY: "a public key" });
  await bench.boss.call(contract.folders.create, {
    project: bench.project,
    body: { environment: "dev", path: "/new-app" },
  });
  const show = 'echo "$0 $*" && ls "$ANDROID_KEYSTORE"';
  const steps = await read("docs/mobile.md", {
    folder: app,
    replace: { "git@github.com:example/certificates.git": shared },
    env: {
      ...{ HIRZ_URL: bench.server.url, HIRZ_TOKEN: token, HIRZ_PROJECT: bench.project, HIRZ_ENVIRONMENT: "dev" },
      MATCH_PASSWORD: "match password",
    },
    programs: { flutter: show, bundle: `${show} "$SUPPLY_JSON_KEY" "$APP_STORE_CONNECT_API_KEY_KEY_FILEPATH"` },
  });
  expect(saidBy(steps, "build appbundle")).toMatch(/flutter build appbundle\n\S+\/upload\.jks/);
  expect(saidBy(steps, "fastlane beta")).toMatch(/AuthKey_2X9R4HXF34\.p8/);
  expect(saidBy(steps, `--app ${example}.widget`)).toContain("Nothing changed yet, here or at Apple.");
  expect(saidBy(steps, "Phone of Sam")).toContain("device Phone of Sam: add it at Apple");
  expect(saidBy(steps, "mobile match")).toContain(`+ profile ${example}, good until`);
  expect(saidBy(steps, "mobile define")).toContain("API_BASE_URL, MAPS_KEY");
  expect(apple.writes()).toEqual([]);
  const shown = steps.find(({ step }) => step.trim() === "hirz mobile")!.said;
  for (const part of ["upload (Harbor Coffee)", ios, `${ios}.widget`, "2X9R4HXF34"]) expect(shown).toContain(part);
  expect(saidBy(steps, "/driver")).toContain("driver (Harbor Coffee)");
  await files.remove();
}, 90_000);

test("the audit log and the API", async () => {
  await bench.put("/", { API_KEY: "a key", LAST: "1" });
  expect((await read("docs/audit.md"))[0]!.said).toContain("Boss");
  const env = { HIRZ_URL: bench.server.url, HIRZ_TOKEN: token };
  const steps = await read("docs/api.md", { env });
  const [first, second] = saidBy(steps, "reveal=true")
    .trim()
    .split(/(?<=\})(?=\{)/);
  expect(JSON.parse(first!).items[0].slug).toBe("shop");
  expect(JSON.parse(second!).items).toContainEqual(expect.objectContaining({ name: "API_KEY", value: "a key" }));
  const { items } = await bench.boss.call(contract.projects.list);
  expect(items.map(({ slug }) => slug).sort()).toEqual(["billing", "orders", "shop", "warehouse"]);
  // The same key a second time makes nothing new.
  await read("docs/api.md", { env, part: "Try again without doing it twice" });
  expect((await bench.boss.call(contract.projects.list)).items).toHaveLength(4);
  for (const text of samples("docs/api.md", "json"))
    expect(ErrorBody.safeParse(JSON.parse(text)).error).toBeUndefined();
}, 60_000);

describe("with a database", () => {
  let connection: string;
  beforeAll(async () => {
    const body = { kind: "postgresql" as const, name: "Orders", settings: shop.settings };
    connection = (await bench.boss.call(contract.connections.create, { body })).id;
  });
  const project = "shop";

  test("rotations", async () => {
    const { boss } = bench;
    await bench.put("/db", { X: "1" });
    const accounts = ["a", "b"].map((one) => `${one}_${shop.database}`);
    await ask(shop.url, ...accounts.map((one) => `create role ${one} login`));
    const shared = { name: "Orders", environment: "dev", path: "/db" };
    const { id } = await boss.call(contract.rotations.create, {
      project,
      body: { ...shared, kind: "postgres-credentials", connection, settings: { accounts } },
    });
    try {
      await runRotation(bench.server.services, { id });
      await read("docs/rotations.md", { replace: { "<id>": id } });
      await runRotation(bench.server.services, { id });
      const now = await boss.call(contract.rotations.get, { project, rotation: id });
      expect(now).toMatchObject({ problem: null, count: 2 });
    } finally {
      await boss.call(contract.rotations.delete, { project, rotation: id });
      await ask(shop.url, ...accounts.map((one) => `drop role ${one}`));
    }
  }, 60_000);

  test("dynamic secrets", async () => {
    const shared = { environment: "dev", usual: 60, longest: 3600 };
    await bench.boss.call(contract.dynamic.create, {
      project,
      body: { ...shared, name: "orders", kind: "postgresql", connection, settings: {} },
    });
    await bench.boss.call(contract.dynamic.create, {
      project,
      body: { ...shared, name: "servers", kind: "ssh", settings: { users: ["deploy"] } },
    });
    const steps = await read("docs/dynamic-secrets.md", {
      programs: {
        npm: 'echo "npm $* as $DATABASE_URL"',
        ssh: 'grep -q "PRIVATE KEY" ./id && grep -q cert-v01 ./id-cert.pub && echo "ssh $*"',
      },
    });
    expect(saidBy(steps, "orders")).toMatch(/npm run migrate as postgres(ql)?:\/\/hirz_/);
    expect(saidBy(steps, "servers")).toContain("deploy@web-1");
    expect(existsSync(join(folder, "id"))).toBe(false);
  }, 60_000);

  test("gateways, and a relay of one's own", async () => {
    const { token: gateway } = await bench.boss.call(contract.gateways.create, { body: { name: "Office" } });
    const online = () =>
      until(async () => {
        const { items } = await bench.boss.call(contract.gateways.list);
        return items[0]!.instances.some((one) => one.online);
      });
    await read("docs/gateways.md", {
      replace: {
        "https://secrets.example.com": bench.server.url,
        "hzg_…": gateway,
        "db.internal:5432": `${shop.host}:${shop.port}`,
        "hirz/cli": "hirz-cli-image",
        "4100": "0",
      },
      forever: ["gateway", "relay"],
      programs: { docker: 'echo "docker $*"' },
      look: online,
    });
  }, 60_000);
});

test("files that keep themselves up to date", async () => {
  const etc = join(folder, "etc");
  mkdirSync(etc, { recursive: true });
  const write = (path: string, secrets: { name: string; value: string }[]) =>
    bench.boss.call(contract.secrets.write, { project: "shop", body: { environment: "prod", path, secrets } });
  await write("/", [{ name: "PORT", value: "80" }]);
  await write("/db", [
    { name: "HOST", value: "db" },
    { name: "PASSWORD", value: 'a "quoted" one' },
  ]);
  const page = { replace: { "/etc/shop": etc }, forever: ["agent"] };
  await read("docs/agent.md", {
    ...page,
    programs: { systemctl: `echo "$*" >> ${etc}/reloads` },
    look: async () => {
      expect(readFileSync(join(etc, "app.env"), "utf8")).toContain("PORT=");
      expect(readFileSync(join(etc, "database.conf"), "utf8")).toBe('host = db\npassword = "a \\"quoted\\" one"\n');
      await until(() => existsSync(join(etc, "reloads")));
      expect(readFileSync(join(etc, "reloads"), "utf8")).toBe("reload shop\n");
    },
  });
}, 60_000);

test("move here", async () => {
  const stand = doppler({
    environments: [{ id: "prd", name: "Production" }],
    configs: [{ name: "prd", environment: "prd", root: true, secrets: { FROM_DOPPLER: { raw: "yes" } } }],
  });
  Object.assign(bench.road.routes, stand.routes);
  const { id } = await bench.connect(stand);
  await bench.boss.call(contract.connections.update, { connection: id, body: { name: "old" } });
  const old = scratch("hirz-old");
  writeFileSync(join(old, ".env"), "FROM_FILE=yes\n");
  const env = { HIRZ_URL: bench.server.url, HIRZ_TOKEN: token };
  const steps = await runGuide("docs/migrate/README.md", {
    folder: old,
    env,
    // The first part has just made a project with this name.
    replace: { "--name Shop": "--name Old", "--project shop": "--project old" },
  });
  expect(steps).toHaveLength(2);
  const { items } = await bench.boss.call(contract.secrets.list, { project: "old", query: { environment: "dev" } });
  expect(items.map(({ name }) => name)).toEqual(["FROM_FILE"]);
}, 60_000);
