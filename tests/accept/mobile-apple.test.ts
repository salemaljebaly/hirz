import { afterAll, beforeAll, expect, test } from "bun:test";
import { readKeystore, readProfile } from "@hirz/certificates";
import { type ApplePlan, type BodyInput, contract } from "@hirz/contracts";
import { network } from "../support/clouds";
import { mobileFiles } from "../support/mobile";
import { type Client, join, owner, refused, type TestServer, testServer } from "../support/server";
import { appleStandIn } from "../support/services/app-store-connect";

const { mobile, secrets, projects } = contract;
const project = "shop";
const shop = "com.harborcoffee.shop";
let server: TestServer;
let me: Client;
let files: Awaited<ReturnType<typeof mobileFiles>>;
let apple: Awaited<ReturnType<typeof appleStandIn>>;
type Asked = Omit<NonNullable<BodyInput<typeof mobile.applePlan>>, "environment" | "path">;

/** Every test has a team of its own at Apple. The server is the same. */
const fresh = async () => {
  apple = await appleStandIn(files);
};
beforeAll(async () => {
  files = await mobileFiles();
  server = await testServer({}, { send: network({ "api.appstoreconnect.apple.com": (one) => apple.route(one) }) });
  me = await owner(server);
  await me.call(projects.create, { body: { name: "Shop" } });
}, 60_000);
afterAll(async () => {
  await server.stop();
  await files.remove();
});

const connect = (path: string, more: object = {}) =>
  me.call(mobile.ios, {
    project,
    body: { environment: "dev", path, storeKey: apple.key, storeIssuer: apple.issuer, ...more },
  });
const look = (path: string, asked: Asked = {}, who = me) =>
  who.call(mobile.applePlan, { project, body: { environment: "dev", path, ...asked } });
const carryOut = (path: string, plan: ApplePlan, asked: Asked = {}, who = me) =>
  who.call(mobile.apple, { project, body: { environment: "dev", path, ...asked, plan: plan.id } });
const value = async (name: string, path: string) =>
  (await me.call(secrets.get, { project, name, query: { environment: "dev", path, reveal: "true" } })).value!;
const keptProfile = async (path: string, name = "IOS_PROFILE") =>
  readProfile(Buffer.from(await value(name, path), "base64"));
const app = async (path: string) =>
  (await me.call(mobile.show, { project, query: { environment: "dev" } })).apps.find((one) => one.path === path)?.ios;

test("a new app gets its certificate and profiles, and looking first changes nothing at Apple", async () => {
  await fresh();
  for (const one of [shop, `${shop}.widget`, "com.harborcoffee.driver"]) apple.app(one);
  await connect("/new");
  const empty = await look("/new");
  expect(empty).toMatchObject({ steps: [], problems: [{ code: "no-app" }] });
  expect(empty.account.apps.map(({ app }) => app)).toEqual(["com.harborcoffee.driver", shop, `${shop}.widget`]);

  const asked = { apps: [shop, `${shop}.widget`] };
  const plan = await look("/new", asked);
  expect(plan.steps).toEqual([
    { do: "make", what: "certificate", name: "distribution", why: "missing" },
    { do: "make", what: "profile", name: shop, why: "missing" },
    { do: "make", what: "profile", name: `${shop}.widget`, why: "missing" },
  ]);
  expect(apple.writes()).toEqual([]);
  expect(await app("/new")).toMatchObject({ certificate: null, profiles: [] });

  const answer = await carryOut("/new", plan, asked);
  expect(answer).toMatchObject({ done: plan.steps, problem: null, request: null });
  expect(apple.writes()).toEqual(["POST /v1/certificates", "POST /v1/profiles", "POST /v1/profiles"]);
  const now = (await app("/new"))!;
  expect(now.problems).toEqual([]);
  expect(now.certificate?.team).toBe(apple.team);
  expect(now.profiles.map(({ profile }) => profile?.app).sort()).toEqual([shop, `${shop}.widget`]);
  // The key that was made here opens, and it is the one of the certificate.
  const store = readKeystore(
    Buffer.from(await value("IOS_CERTIFICATE", "/new"), "base64"),
    await value("IOS_CERTIFICATE_PASSWORD", "/new"),
  );
  expect(store.entries[0]?.certificate?.fingerprint).toBe(now.certificate!.sha256);

  const again = await look("/new");
  expect(again).toMatchObject({ steps: [], problems: [] });
  expect(again.fine.map(({ what }) => what)).toEqual(["certificate", "profile", "profile"]);
  expect(again.account.certificates).toEqual([expect.objectContaining({ here: true })]);
}, 60_000);

test("a certificate that is good stays, and a profile that Apple has already is brought and not made", async () => {
  await fresh();
  apple.app(shop);
  const mine = await files.certificate(apple.team, 300, "pass");
  const atApple = apple.certificate(mine.pem);
  const old = await files.profile(shop, apple.team, 10, mine);
  await connect("/ready", { certificate: mine.file, password: "pass", profiles: [old.file] });
  await apple.profile("IOS_APP_STORE", "ends soon", shop, atApple, [], 5);
  const ready = await apple.profile("IOS_APP_STORE", "made by somebody", shop, atApple, [], 200);
  const plan = await look("/ready");
  expect(plan.fine).toMatchObject([{ what: "certificate", name: mine.name }]);
  expect(plan.steps).toEqual([{ do: "bring", what: "profile", name: shop, why: "ends-soon" }]);
  await carryOut("/ready", plan);
  expect(apple.writes()).toEqual([]);
  expect((await keptProfile("/ready")).uuid).toBe(ready.attributes.uuid!);
  expect(await value("IOS_CERTIFICATE", "/ready")).toBe(mine.file.data);

  // Somebody changed what the app may do, and Apple calls the profile invalid.
  ready.attributes.profileState = "INVALID";
  const next = await look("/ready");
  expect(next.steps).toEqual([{ do: "make", what: "profile", name: shop, why: "invalid" }]);
  await carryOut("/ready", next);
  expect(await look("/ready")).toMatchObject({ steps: [], problems: [] });

  // A certificate that was revoked signs nothing any more, and its profiles go with it.
  apple.there.certificates.length = 0;
  expect((await look("/ready")).steps).toEqual([
    { do: "make", what: "certificate", name: mine.name, why: "not-at-apple" },
    { do: "make", what: "profile", name: shop, why: "other-certificate" },
  ]);
}, 60_000);

test("a new device is added, and the profile is made again with every device", async () => {
  await fresh();
  apple.app(shop);
  expect((await connect("/test")).commit).toBeTruthy();
  const kind = "ad-hoc" as const;
  expect((await look("/test", { kind, apps: [shop] })).problems).toEqual([{ code: "no-devices", name: "" }]);
  apple.device("Phone of Lina", "00008110-000A1C2E3F80801E");
  apple.device("Television", "00008110-00000000000000AA", "APPLE_TV");
  const first = await look("/test", { kind, apps: [shop] });
  expect(first.account.devices.map(({ name }) => name)).toEqual(["Phone of Lina"]);
  await carryOut("/test", first, { kind, apps: [shop] });
  expect((await keptProfile("/test")).udids).toEqual(["00008110-000A1C2E3F80801E"]);

  const asked = { kind, devices: [{ name: "Phone of Sam", udid: "00008110-000B1C2E3F80801F" }] };
  const plan = await look("/test", asked);
  expect(plan.steps).toEqual([
    { do: "register", what: "device", name: "Phone of Sam", why: "missing" },
    { do: "make", what: "profile", name: shop, why: "other-devices" },
  ]);
  await carryOut("/test", plan, asked);
  expect((await keptProfile("/test")).udids).toHaveLength(2);
  expect((await look("/test", asked)).steps).toEqual([]);
  // The same certificate would sign for the store as well, and for development another one is needed.
  expect((await look("/test", { kind: "development", apps: [shop] })).problems[0]?.code).toBe("other-kind");
}, 60_000);

test("a lost answer is looked up at Apple, and nothing is made twice", async () => {
  await fresh();
  apple.app(shop);
  await connect("/lost");
  const asked = { apps: [shop] };
  apple.lose = { path: "/v1/certificates", when: "after" };
  expect(await carryOut("/lost", await look("/lost", asked), asked)).toMatchObject({ problem: null });
  expect(apple.there.certificates).toHaveLength(1);
  expect((await app("/lost"))?.problems).toEqual([]);

  apple.there.profiles[0]!.attributes.profileState = "INVALID";
  apple.lose = { path: "/v1/profiles", when: "after" };
  expect(await carryOut("/lost", await look("/lost"))).toMatchObject({ problem: null });
  expect(apple.there.profiles).toHaveLength(2);
  expect((await keptProfile("/lost")).uuid).toBe(apple.there.profiles[1]!.attributes.uuid!);
}, 60_000);

test("what was made before a failure is kept, and the next time only the rest is done", async () => {
  await fresh();
  apple.app(shop);
  await connect("/half");
  const asked = { apps: [shop] };
  apple.lose = { path: "/v1/profiles", when: "before" };
  const answer = await carryOut("/half", await look("/half", asked), asked);
  expect(answer.done).toMatchObject([{ what: "certificate" }]);
  expect(answer.problem).toContain("did not answer");
  expect(answer.commit).toBeTruthy();
  const rest = await look("/half", asked);
  expect(rest.steps).toMatchObject([{ do: "make", what: "profile" }]);
  await carryOut("/half", rest, asked);
  expect(apple.there.certificates).toHaveLength(1);
  expect((await app("/half"))?.problems).toEqual([]);

  // Apple gives a team only a few certificates. It says so, and nothing is kept that is not there.
  const other = await files.certificate(apple.team, 300, "x");
  apple.certificate(other.pem);
  await connect("/full");
  const refusal = await refused(carryOut("/full", await look("/full", asked), asked));
  expect(refusal.code).toBe("provider_failed");
  expect(refusal.message).toContain("Revoke one that nobody uses");
  expect((await app("/full"))?.certificate).toBeNull();
}, 60_000);

test("only the plan that was seen is carried out, once", async () => {
  await fresh();
  apple.app(shop);
  await connect("/twice");
  const asked = { apps: [shop] };
  const plan = await look("/twice", asked);
  const both = await Promise.allSettled([carryOut("/twice", plan, asked), carryOut("/twice", plan, asked)]);
  expect(both.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
  expect(apple.there.certificates).toHaveLength(1);
  expect((await refused(carryOut("/twice", plan, asked))).code).toBe("conflict");
  expect((await look("/twice", { apps: ["com.example.unknown"] })).problems).toEqual([
    { code: "not-registered", name: "com.example.unknown" },
  ]);
}, 60_000);

test("a certificate that is imported is renewed where it is, and a wrong or a missing key is told", async () => {
  await fresh();
  apple.app(shop);
  const old = await files.certificate(apple.team, 10, "pass");
  apple.certificate(old.pem);
  await connect("/team", { certificate: old.file, password: "pass" });
  await me.call(secrets.write, {
    project,
    body: { environment: "dev", path: "/one", secrets: [{ name: "OTHER", value: "x" }] },
  });
  await me.call(contract.folders.setImports, {
    project,
    body: { environment: "dev", path: "/one", imports: [{ environment: "dev", path: "/team" }] },
  });
  expect(await look("/one", { apps: [shop] })).toMatchObject({
    steps: [],
    problems: [{ code: "imported", name: "dev/team" }],
  });

  expect((await refused(look("/nothing", { apps: [shop] }))).code).toBe("invalid_request");
  await connect("/wrong", { storeKey: await files.storeKey("AAAAAAAAAA"), storeKeyId: apple.keyId });
  const wrong = await refused(look("/wrong", { apps: [shop] }));
  expect([wrong.code, wrong.details.status]).toEqual(["provider_failed", 401]);
}, 60_000);

test("only those who may write there can do it, and only those who may read the key can look", async () => {
  await fresh();
  apple.app(shop);
  await connect("/rights");
  const asked = { apps: [shop] };
  const plan = await look("/rights", asked);
  const guest = await join(server, me, "Guest");
  const allow = (actions: ("project.read" | "secrets.list" | "secrets.read" | "secrets.write")[]) =>
    me.call(projects.grant, {
      project,
      body: { principal: { kind: "user", id: guest.person.id }, rules: [{ effect: "allow", actions }] },
    });
  await allow(["project.read", "secrets.list", "secrets.write"]);
  expect(await refused(look("/rights", asked, guest))).toMatchObject({ status: 403 });
  expect(await refused(carryOut("/rights", plan, asked, guest))).toMatchObject({ status: 403 });
  const stranger = await owner(server, "Stranger");
  expect((await refused(look("/rights", asked, stranger))).status).toBe(404);
  expect(apple.writes()).toEqual([]);
}, 60_000);

test("on a protected path the files wait for a yes, and until then no second certificate is made", async () => {
  await fresh();
  apple.app(shop);
  await connect("/guarded");
  const reviewer = await join(server, me, "Reviewer");
  const approvers = [{ kind: "user" as const, id: reviewer.person.id }];
  await me.call(contract.policies.create, {
    project,
    body: {
      ...{ kind: "change", name: "Guard", environments: ["dev"], path: "/guarded" },
      steps: [{ approvers, needed: 1 }],
    },
  });
  const asked = { apps: [shop] };
  const plan = await look("/guarded", asked);
  const helper = await join(server, me, "Helper");
  const actions = ["project.read", "secrets.list", "secrets.read", "secrets.write"] as const;
  await me.call(projects.grant, {
    project,
    body: { principal: { kind: "user", id: helper.person.id }, rules: [{ effect: "allow", actions: [...actions] }] },
  });
  expect((await refused(carryOut("/guarded", plan, asked, helper))).code).toBe("approval_needed");
  expect(apple.writes()).toEqual([]);

  const answer = await carryOut("/guarded", plan, asked);
  expect(answer).toMatchObject({ commit: null, request: expect.any(String), problem: null });
  expect(await app("/guarded")).toMatchObject({ certificate: null });
  const again = await refused(carryOut("/guarded", await look("/guarded", asked), asked));
  expect([again.code, again.details.request]).toEqual(["conflict", answer.request]);
  expect(apple.there.certificates).toHaveLength(1);
}, 60_000);

test("somebody is told of certificates that are not here, and of extensions that nobody named", async () => {
  await fresh();
  for (const one of [shop, `${shop}.widget`, "com.harborcoffee.shopping"]) apple.app(one);
  apple.certificate((await files.certificate(apple.team, 200, "x")).pem);
  apple.certificate((await files.certificate(apple.team, 200, "x")).pem, "DEVELOPMENT");
  apple.certificate((await files.certificate(apple.team, -1, "x")).pem);
  await connect("/told");
  const plan = await look("/told", { apps: [shop] });
  expect(plan.hints).toEqual([
    { code: "bring-certificate", names: ["Apple Distribution"] },
    { code: "more-apps", names: [`${shop}.widget`] },
  ]);
  expect((await look("/told", { apps: [shop, `${shop}.widget`] })).hints).toHaveLength(1);
}, 60_000);
