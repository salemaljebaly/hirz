import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { notices as noticeRows } from "@hirz/db";
import { words } from "../../apps/api/src/core/words";
import { tellMobileEndings } from "../../apps/api/src/modules/mobile/endings";
import { mobileFiles } from "../support/mobile";
import { type Client, join, owner, refused, type TestServer, testServer } from "../support/server";

const { mobile, secrets, projects, notices } = contract;
let server: TestServer;
let me: Client;
let files: Awaited<ReturnType<typeof mobileFiles>>;
const project = "shop";
const team = "AB12CD34EF";
beforeAll(async () => {
  files = await mobileFiles();
  server = await testServer();
  me = await owner(server);
  await me.call(projects.create, { body: { name: "Shop" } });
}, 60_000);
afterAll(async () => {
  await server.stop();
  await files.remove();
});

const dev = (path: string) => ({ environment: "dev", path });
const app = async (path: string, who = me, environment = "dev") =>
  (await who.call(mobile.show, { project, query: { environment } })).apps.find((one) => one.path === path);
const value = async (name: string, path: string) =>
  (await me.call(secrets.get, { project, name, query: { ...dev(path), reveal: "true" } })).value;
const problemOf = async (work: Promise<unknown>) =>
  ((await refused(work)).details.problems as { field: string; problem: string }[])[0];
const put = (name: string, value: string, path: string) =>
  me.call(secrets.write, { project, body: { ...dev(path), secrets: [{ name, value }] } });

test("a keystore and its password are enough: the alias and the key are found, and the fingerprints are shown", async () => {
  const keystore = await files.keystore("upload.jks", "store-pass", "upload");
  const seen = await me.call(mobile.check, { project, body: { file: keystore, password: "store-pass" } });
  expect(seen).toMatchObject({ kind: "keystore", opened: true, keys: [{ alias: "upload", owner: "Harbor Coffee" }] });
  expect(await me.call(mobile.check, { project, body: { file: keystore } })).toMatchObject({ opened: false, keys: [] });
  // Looking keeps nothing.
  expect(await app("/shop")).toBeUndefined();

  expect(await problemOf(me.call(mobile.android, { project, body: { ...dev("/shop"), keystore } }))).toEqual({
    field: "body.password",
    problem: "Enter the password of the file.",
  });
  expect(
    await problemOf(me.call(mobile.android, { project, body: { ...dev("/shop"), keystore, password: "wrong" } })),
  ).toMatchObject({ field: "body.password" });
  const play = await files.playAccount("robot@harbor.iam.gserviceaccount.com");
  const saved = await me.call(mobile.android, {
    project,
    body: { ...dev("/shop"), keystore, password: "store-pass", play },
  });
  expect(saved.commit).toBeTruthy();
  expect(await value("ANDROID_KEYSTORE", "/shop")).toBe(keystore.data);
  expect(await value("ANDROID_KEY_ALIAS", "/shop")).toBe("upload");
  expect(await value("ANDROID_KEY_PASSWORD", "/shop")).toBe("store-pass");
  const { android, ios } = (await app("/shop"))!;
  expect(ios).toBeNull();
  expect(android).toMatchObject({
    file: { name: "upload.jks" },
    key: { ...seen.keys[0], team: null },
    aliases: ["upload"],
    play: { account: "robot@harbor.iam.gserviceaccount.com" },
    problems: [],
  });
  // The same once more makes no version that says nothing.
  const again = { ...dev("/shop"), keystore, password: "store-pass", play };
  expect((await me.call(mobile.android, { project, body: again })).commit).toBeNull();
}, 30_000);

test("a key with its own password, and what is wrong later is said with the name of the secret", async () => {
  const keystore = await files.keystore("old.jks", "store-pass", "first", "key-pass");
  const body = { ...dev("/old"), keystore, password: "store-pass" };
  expect(await problemOf(me.call(mobile.android, { project, body }))).toMatchObject({ field: "body.keyPassword" });
  expect(await problemOf(me.call(mobile.android, { project, body: { ...body, alias: "other" } }))).toMatchObject({
    field: "body.alias",
  });
  await me.call(mobile.android, { project, body: { ...body, keyPassword: "key-pass" } });
  expect((await app("/old"))!.android!.problems).toEqual([]);
  const problems = async () => (await app("/old"))!.android!.problems;
  await put("ANDROID_KEY_PASSWORD", "changed", "/old");
  expect(await problems()).toEqual([{ code: "wrong-key-password", secret: "ANDROID_KEY_PASSWORD" }]);
  await put("ANDROID_KEY_ALIAS", "gone", "/old");
  expect(await problems()).toEqual([{ code: "no-such-key", secret: "ANDROID_KEY_ALIAS" }]);
  await put("ANDROID_KEYSTORE_PASSWORD", "changed", "/old");
  expect(await problems()).toEqual([{ code: "wrong-password", secret: "ANDROID_KEYSTORE_PASSWORD" }]);
  await put("ANDROID_KEYSTORE", "not a file", "/old");
  expect(await problems()).toEqual([{ code: "not-a-file", secret: "ANDROID_KEYSTORE" }]);
}, 30_000);

test("a new keystore can be made here, and never in the place of one that an app may need", async () => {
  await me.call(mobile.android, { project, body: { ...dev("/new"), make: { owner: "Harbor Coffee" } } });
  const { android } = (await app("/new"))!;
  expect(android).toMatchObject({ key: { alias: "upload", owner: "Harbor Coffee" }, problems: [] });
  // Google Play wants a key that ends after October 2033.
  expect(new Date(android!.key!.until).getFullYear()).toBeGreaterThan(2050);
  // Java opens it as well.
  const made = `${files.folder}/made.jks`;
  await Bun.write(made, Buffer.from((await value("ANDROID_KEYSTORE", "/new"))!, "base64"));
  const password = (await value("ANDROID_KEYSTORE_PASSWORD", "/new"))!;
  const listed = await Bun.$`keytool -list -v -keystore ${made} -storepass ${password}`.quiet().text();
  expect(listed).toContain(android!.key!.sha1);
  const again = me.call(mobile.android, { project, body: { ...dev("/new"), make: { owner: "Harbor Coffee" } } });
  expect((await refused(again)).code).toBe("already_exists");
}, 60_000);

test("a certificate and its profiles are checked against each other", async () => {
  const mine = await files.certificate(team, 300, "p12-pass");
  const other = await files.certificate(team, 300, "p12-pass");
  const [shop, widget, wrong, foreign] = await Promise.all([
    files.profile("com.harborcoffee.shop", team, 200, mine),
    files.profile("com.harborcoffee.shop.widget", team, 200, mine),
    files.profile("com.harborcoffee.shop.watch", team, 200, other),
    files.profile("com.other.app", "ZZ99ZZ99ZZ", 200, mine),
  ]);
  const seen = await me.call(mobile.check, { project, body: { file: shop.file } });
  expect(seen).toMatchObject({ kind: "profile", profile: { app: "com.harborcoffee.shop", kind: "app-store" } });
  const ofMine = await me.call(mobile.check, { project, body: { file: mine.file, password: "p12-pass" } });
  expect(ofMine).toMatchObject({ kind: "certificate", keys: [{ team, owner: mine.name }] });

  await me.call(mobile.ios, {
    project,
    body: {
      ...dev("/ios"),
      certificate: mine.file,
      password: "p12-pass",
      profiles: [shop.file, widget.file],
      storeKey: await files.storeKey("2X9R4HXF34"),
      storeIssuer: "57246542-96fe-1a63-e053-0824d011072a",
    },
  });
  const ios = async () => (await app("/ios"))!.ios!;
  expect(await ios()).toMatchObject({
    certificate: { sha256: mine.fingerprint, team },
    profiles: [
      { secret: "IOS_PROFILE", profile: { uuid: shop.uuid } },
      { secret: "IOS_PROFILE_COM_HARBORCOFFEE_SHOP_WIDGET_APP_STORE", profile: { uuid: widget.uuid } },
    ],
    store: { keyId: "2X9R4HXF34" },
    problems: [],
  });
  // A newer one for the same app takes the place of the old one, and the others stay.
  const newer = await files.profile("com.harborcoffee.shop", team, 300, mine);
  await me.call(mobile.ios, { project, body: { ...dev("/ios"), profiles: [newer.file, wrong.file, foreign.file] } });
  const { profiles, problems } = await ios();
  expect(profiles.map(({ secret, profile }) => [secret, profile!.uuid])).toEqual([
    ["IOS_PROFILE", newer.uuid],
    ["IOS_PROFILE_COM_HARBORCOFFEE_SHOP_WATCH_APP_STORE", wrong.uuid],
    ["IOS_PROFILE_COM_HARBORCOFFEE_SHOP_WIDGET_APP_STORE", widget.uuid],
    ["IOS_PROFILE_COM_OTHER_APP_APP_STORE", foreign.uuid],
  ]);
  expect(problems).toEqual([
    { code: "other-certificate", secret: "IOS_PROFILE_COM_HARBORCOFFEE_SHOP_WATCH_APP_STORE" },
    { code: "other-team", secret: "IOS_PROFILE_COM_OTHER_APP_APP_STORE" },
  ]);
  const bad = { name: "a.mobileprovision", data: Buffer.from("nothing").toString("base64") };
  expect(await problemOf(me.call(mobile.ios, { project, body: { ...dev("/ios"), profiles: [bad] } }))).toMatchObject({
    field: "body.profiles.0",
  });
}, 60_000);

test("who may not read the values sees that there are files, and nothing of what is in them", async () => {
  const guest = await join(server, me, "Guest");
  const rules = [{ effect: "allow" as const, actions: ["project.read" as const, "secrets.list" as const] }];
  await me.call(projects.grant, { project, body: { principal: { kind: "user", id: guest.person.id }, rules } });
  const { android } = (await app("/shop", guest))!;
  expect(android).toMatchObject({ file: { name: "upload.jks" }, key: null, aliases: [], play: { account: null } });
  expect(android!.problems.map(({ code }) => code)).toEqual(["not-allowed", "not-allowed"]);
  const { ios } = (await app("/ios", guest))!;
  expect(ios).toMatchObject({ certificate: null });
  expect(ios!.profiles.map(({ profile }) => profile)).toEqual([null, null, null, null]);
  const body = { ...dev("/shop"), make: { owner: "Guest" } };
  expect((await refused(guest.call(mobile.android, { project, body }))).status).toBe(403);
  const stranger = await owner(server, "Stranger");
  const elsewhere = stranger.call(mobile.show, { project, query: { environment: "dev" } });
  expect((await refused(elsewhere)).status).toBe(404);
});

test("files that several apps share come from one folder, through an import", async () => {
  await me.call(contract.folders.create, { project, body: dev("/second") });
  await me.call(contract.folders.setImports, {
    project,
    body: { ...dev("/second"), imports: [{ environment: "dev", path: "/ios" }] },
  });
  expect((await app("/second"))!.ios!.certificate).toMatchObject({ team });
});

test("people hear before a certificate or a profile ends, once for each of the chosen days", async () => {
  const lead = await join(server, me, "Lead");
  const ending = await files.certificate(team, 6, "p12-pass");
  const [soon, later] = await Promise.all([
    files.profile("com.harborcoffee.soon", team, 13, ending, 0, "Soon"),
    files.profile("com.harborcoffee.later", team, 90, ending, 0, "Later"),
  ]);
  await server.services.system.delete(noticeRows);
  const body = { certificate: ending.file, password: "p12-pass", profiles: [soon.file, later.file] };
  await me.call(mobile.ios, { project, body: { ...dev("/ending"), ...body } });
  // The same certificate signs in two environments, and that is one piece of news.
  await me.call(mobile.ios, { project, body: { environment: "prod", path: "/", ...body } });
  await Promise.all([tellMobileEndings(server.services), tellMobileEndings(server.services)]);
  await tellMobileEndings(server.services);
  const { items } = await me.call(notices.list, { query: {} });
  expect(items.map(({ kind, data }) => [kind, data.kind, data.name, data.days]).sort()).toEqual([
    ["certificate-ending", "profile", "Soon", "14"],
    ["certificate-ending", "signing", ending.name, "7"],
  ]);
  expect((await lead.call(notices.list, { query: {} })).items).toEqual([]);
  expect(items.every(({ page }) => page.startsWith("/projects/shop/mobile?environment="))).toBe(true);
  const say = (language: "en" | "ar") => words[language].notices["certificate-ending"](items.at(-1)!.data as never);
  expect([say("en"), say("ar")].join("\n")).toMatch(/ends in (7|14) days\n.*بعد/);
}, 60_000);
