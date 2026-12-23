import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join as pathOf } from "node:path";
import { type AccountKind, contract } from "@hirz/contracts";
import { aws } from "@hirz/providers";
import { $ } from "bun";
import { dueSessions } from "../../apps/api/src/modules/accounts/ends";
import { runRotation } from "../../apps/api/src/modules/rotations/engine";
import { accountRoom } from "../support/accounts";
import { type CommandLine, commandLine, until } from "../support/cli";
import type { Route } from "../support/clouds";
import { container } from "../support/container";
import { farAway } from "../support/far-away";
import { owner, type TestServer, testServer } from "../support/server";
import { credentialServices, type KeyService } from "../support/services/credentials";
import { answers } from "../support/services/stand-in";
import { Road } from "../support/syncs";

/**
 * Sessions with clouds. The programs are the real ones, and what they talk to
 * is moto for AWS, and stand-ins that check who asks for the others.
 */
const { rotations, folders, connections, accountSessions, projects, tokens } = contract;
const road = new Road();
const far: Record<string, Route> = {};
let away: Awaited<ReturnType<typeof farAway>>;
let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
let project: string;
let cli: CommandLine;
let moto: Awaited<ReturnType<typeof container>>;
let shopKeys: KeyService["connection"];
const [azure, google, snowflake] = [
  credentialServices.azure(),
  credentialServices.google(),
  credentialServices.snowflake(),
] as KeyService[];
const region = "eu-west-1";
const tenant = "7d0e54aa-54a8-4d2f-9f0a-1c9c0d1b2a33";
const subscription = "0b1f6471-1bf0-4dda-aec3-111122223333";
/** Tokens that a cloud gave to somebody with the right secret. */
const given = new Set<string>();
const known = (request: Request) => given.has((request.headers.get("authorization") ?? "").replace("Bearer ", ""));

/** Everything that the program for Azure asks before it believes that it is there. */
function azureFar() {
  const login = "https://login.microsoftonline.com";
  const token: Route = answers({
    [`POST /${tenant}/oauth2/v2.0/token`]: ({ text }) => {
      const { client_id = "", client_secret = "", scope = "" } = Object.fromEntries(new URLSearchParams(text));
      if (!azure!.works({ clientId: client_id, clientSecret: client_secret }))
        return Response.json({ error: "invalid_client" }, { status: 401 });
      const access_token = `${new URL(scope.replace("/.default", "")).hostname}-${crypto.randomUUID()}`;
      given.add(access_token);
      return { access_token, token_type: "Bearer", expires_in: 3600 };
    },
    "GET /common/discovery/instance": () => ({
      tenant_discovery_endpoint: `${login}/${tenant}/v2.0/.well-known/openid-configuration`,
      metadata: [],
    }),
    [`GET /${tenant}/v2.0/.well-known/openid-configuration`]: () => ({
      ...{ issuer: `${login}/${tenant}/v2.0`, authorization_endpoint: `${login}/${tenant}/oauth2/v2.0/authorize` },
      token_endpoint: `${login}/${tenant}/oauth2/v2.0/token`,
    }),
  });
  const own = azure!.routes["login.microsoftonline.com"]!;
  far["login.microsoftonline.com"] = (request) =>
    new URL(request.url).pathname.startsWith("/tenant/") ? own(request) : token(request);
  far["management.azure.com"] = answers(
    {
      "GET /subscriptions": () => ({
        value: [
          {
            ...{ id: `/subscriptions/${subscription}`, subscriptionId: subscription, displayName: "Shop" },
            ...{ state: "Enabled", tenantId: tenant },
          },
        ],
      }),
      [`GET /subscriptions/${subscription}/resourcegroups`]: () => ({ value: [{ name: "orders", location: "eu" }] }),
    },
    { allowed: known },
  );
}
function googleFar() {
  const sign = google!.routes["oauth2.googleapis.com"]!;
  far["oauth2.googleapis.com"] = async (request) => {
    const answer = await sign(request);
    if (answer.ok) given.add((await answer.clone().json()).access_token);
    return answer;
  };
  far["cloudresourcemanager.googleapis.com"] = answers(
    { "GET /v1/projects": () => ({ projects: [{ projectId: "shop", name: "Shop", projectNumber: "7" }] }) },
    { allowed: known },
  );
}

beforeAll(async () => {
  moto = await container("motoserver/moto:latest", { port: 5000 });
  const call = (keys: { accessKeyId: string; secretAccessKey: string }) =>
    aws({
      keys: async () => ({ ...keys, until: Number.POSITIVE_INFINITY }),
      region,
      service: "iam",
      endpoint: moto.url,
    });
  await fetch(`${moto.url}/moto-api/reset-auth`, { method: "POST", body: "4" });
  const anybody = call({ accessKeyId: "x", secretAccessKey: "x" });
  const version = "2010-05-08";
  const all = { Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: "*", Resource: "*" }] };
  const policy = { PolicyName: "all", PolicyDocument: JSON.stringify(all) };
  await anybody.form("CreateUser", version, { UserName: "boss" });
  await anybody.form("PutUserPolicy", version, { UserName: "boss", ...policy });
  await anybody.form("CreateUser", version, { UserName: "shop" });
  const xml = await anybody.form("CreateAccessKey", version, { UserName: "boss" });
  const field = (name: string) => new RegExp(`<${name}>([^<]+)<`).exec(xml)![1]!;
  const own = { accessKeyId: field("AccessKeyId"), secretAccessKey: field("SecretAccessKey") };
  shopKeys = ["aws", { ...own, region, endpoint: moto.url }];

  const asMoto: Route = async (request) => {
    const { pathname, search, host } = new URL(request.url);
    const body = await request.arrayBuffer();
    const headers = new Headers(request.headers);
    // The signature is about the name that was asked for.
    headers.set("host", host);
    return fetch(moto.url + pathname + search, {
      ...{ method: request.method, headers, redirect: "manual" },
      ...(body.byteLength && { body }),
    });
  };
  for (const host of [`sts.${region}.amazonaws.com`, "iam.amazonaws.com"]) far[host] = asMoto;
  for (const one of [azure, google, snowflake]) Object.assign(far, one!.routes);
  azureFar();
  googleFar();
  Object.assign(road.routes, far);
  away = await farAway(far);

  server = await testServer({ HIRZ_ALLOW_PRIVATE_TARGETS: "true" }, { send: road.send });
  server.services.reach = away.reach;
  boss = await owner(server, "Boss");
  project = (await boss.call(projects.create, { body: { name: "Shop" } })).slug;
  cli = commandLine(server.url, { HIRZ_PROJECT: project });
  const { token } = await boss.call(tokens.create, { body: { name: "Laptop", days: 30 } });
  expect((await cli.run(["login", "--token-stdin"], token)).code).toBe(0);
  const place = async (...from: string[]) =>
    (await $`uvx ${from} python -c ${"import sys; print(sys.prefix)"}`.quiet().text()).trim();
  const bin = pathOf(cli.folder, "bin");
  mkdirSync(bin);
  const programs = {
    aws: `${await place("--from", "awscli==1.46.3")}/bin/aws`,
    az: `${await place("--python", "3.12", "--prerelease=allow", "--from", "azure-cli==2.94.1")}/bin/python -Im azure.cli`,
    gcloud: Bun.which("gcloud"),
  };
  for (const [name, run] of Object.entries(programs)) {
    writeFileSync(pathOf(bin, name), `#!/bin/sh\nexec ${run} "$@"\n`);
    chmodSync(pathOf(bin, name), 0o755);
  }
  cli.env.PATH = `${bin}:${cli.env.PATH}`;
}, 400_000);
afterAll(async () => {
  await server?.stop();
  await Promise.all([away?.stop(), moto?.stop()]);
}, 60_000);

/** An account whose credential a rotation makes, and that is changed after each session. */
async function accountOf(
  kind: AccountKind,
  service: Pick<KeyService, "connection" | "rotation">,
  settings: (names: Record<string, string>, source: (secret: string) => object) => object,
  rules: object = {},
) {
  const path = `/${kind}`;
  const room = accountRoom({ boss, project, server }, path);
  const [from, given] = service.connection;
  const connection = await boss.call(connections.create, { body: { kind: from, name: kind, settings: given } });
  await boss.call(folders.create, { project, body: { environment: "dev", path } });
  const { id, names } = await boss.call(rotations.create, {
    project,
    body: { name: kind, connection: connection.id, environment: "dev", path, ...service.rotation! },
  });
  const turn = () => runRotation(server.services, { id });
  await turn();
  const { id: template } = await room.template({ change: "after", ...rules });
  expect(await room.add(kind, kind, settings(names, room.source), { template })).toMatchObject({
    ...{ health: "works", changes: "rotation" },
  });
  const read = async () => {
    const values = await room.values();
    return Object.fromEntries(Object.entries(names).map(([part, name]) => [part, values[name]!]));
  };
  return {
    room,
    read,
    /** What happened in the newest session, and that its credential is of no use any more. */
    async after(works: (fields: Record<string, string>) => Promise<boolean> | boolean, before: Record<string, string>) {
      const { items } = await boss.call(accountSessions.list, { project, query: {} });
      const session = items.find(({ account }) => account.name === kind)!;
      expect(session).toMatchObject({ state: "ended", credential: "changing" });
      await turn();
      await dueSessions(server.services);
      expect(await room.get(session.id)).toMatchObject({ credential: "changed" });
      expect([await works(before), await works(await read())]).toEqual([false, true]);
      const recording = await room.recording(session.id);
      for (const { data } of recording.frames)
        for (const [part, value] of Object.entries(before))
          if (/secret|key$|privateKey/i.test(part) && part !== "accessKeyId")
            expect(Buffer.from(data, "base64").toString()).not.toContain(value);
      return recording;
    },
  };
}
const connect = (name: string, ...args: string[]) => cli.run(["connect", name, "--", ...args]);

test("AWS: the real program works with keys that open nothing", async () => {
  const works = (keys: Record<string, string>) =>
    aws({
      keys: async () => ({
        ...(keys as { accessKeyId: string; secretAccessKey: string }),
        until: Number.POSITIVE_INFINITY,
      }),
      ...{ region, service: "sts", endpoint: moto.url },
    })
      .form("GetCallerIdentity", "2011-06-15", {})
      .then(
        () => true,
        () => false,
      );
  const { read, after } = await accountOf(
    "aws-iam",
    { connection: shopKeys, rotation: { kind: "aws-iam-user-secret", settings: { user: "shop" } } },
    ({ accessKeyId, secretAccessKey }, source) => ({
      ...{ region, keyId: source(accessKeyId!), secretKey: source(secretAccessKey!) },
    }),
    { never: ["* https://sts.*/forbidden"] },
  );
  const before = await read();
  const script = "aws sts get-caller-identity --output json; aws iam list-users 2>&1; env";
  const { out, problems } = await connect("aws-iam", "sh", "-c", script);
  expect({ out, problems }).toMatchObject({ out: expect.stringContaining("user/shop") });
  // It has the rights of its user, and no more.
  expect(out).toContain("AccessDenied");
  expect(out).not.toContain(before.secretAccessKey!);
  const { said } = await after(works, before);
  expect(said("request").toString()).toContain(`https://sts.${region}.amazonaws.com/`);
  expect(said("out").toString()).toContain("user/shop");
}, 120_000);

test("Azure: the real program signs in with a word that opens nothing", async () => {
  const { read, after } = await accountOf("azure-cli", azure!, ({ clientId, clientSecret }, source) => ({
    ...{ tenant, clientId: source(clientId!), clientSecret: source(clientSecret!) },
  }));
  const before = await read();
  const script =
    "az account list --query '[].name' -o tsv; az group list --query '[].name' -o tsv; env; ls $AZURE_CONFIG_DIR";
  const { out, problems } = await connect("azure-cli", "sh", "-c", script);
  expect({ out, problems }).toMatchObject({ out: expect.stringContaining("Shop\norders\n") });
  expect(out).not.toContain(before.clientSecret!);
  const { said } = await after((fields) => azure!.works(fields), before);
  expect(said("request").toString()).toContain(`/subscriptions/${subscription}/resourcegroups`);
  for (const token of given) expect(said("out").toString() + said("in").toString()).not.toContain(token);
}, 180_000);

test("Google Cloud: the real program works with a token that opens nothing", async () => {
  const { read, after } = await accountOf("gcp-service-account", google!, ({ key }, source) => ({
    ...{ project: "shop", key: source(key!) },
  }));
  const before = await read();
  const script = "gcloud projects list --format='value(projectId)'; env";
  const { out, problems } = await connect("gcp-service-account", "sh", "-c", script);
  expect({ out, problems }).toMatchObject({ out: expect.stringMatching(/^shop\n/) });
  expect(out).not.toContain(JSON.parse(before.key!).private_key.split("\n")[3]);
  const { said } = await after((fields) => google!.works(fields), before);
  expect(said("request").toString()).toContain("https://cloudresourcemanager.googleapis.com/v1/projects");
}, 120_000);

test("a session goes to its cloud, and nowhere else", async () => {
  const { out } = await connect(
    "aws-iam",
    "sh",
    "-c",
    "curl -s https://example.com/; curl -s https://oauth2.googleapis.com/token",
  );
  expect(out).toContain("not_in_bundle");
  expect(away.seen.filter((one) => one.includes("oauth2")).length).toBe(0);
}, 60_000);

test("Snowflake: statements in the page, signed with a key that nobody sees", async () => {
  const { room, read, after } = await accountOf(
    "snowflake",
    snowflake!,
    ({ user, privateKey }, source) => ({
      ...{ account: "acme-main_eu", username: source(user!), privateKey: source(privateKey!), role: "READER" },
    }),
    { never: ["drop *"] },
  );
  const before = await read();
  const { session, token } = await room.start("snowflake");
  const editor = await room.join(token, "statements");
  const heard: Record<string, any>[] = [];
  editor.hear((said) => void heard.push(said));
  editor.say({ run: 1, text: "select name from orders;" });
  const answer = await until(() => heard.find(({ run }) => run === 1));
  expect(answer.tables).toEqual([
    { columns: ["NAME"], rows: [["a table"], ["a chair"], [null]], changed: null, more: false },
  ]);
  editor.say({ run: 2, text: "drop table orders" });
  expect((await until(() => heard.find(({ run }) => run === 2))).error).toContain("not allowed here");
  const from = performance.now();
  await boss.call(accountSessions.end, { project, session: session.id });
  expect(await editor.over).toStartWith("ended:");
  expect(performance.now() - from).toBeLessThan(2000);
  snowflake!.makeRoom?.();
  const { said } = await after((fields) => snowflake!.works(fields), before);
  expect(said("command").toString()).toContain("select name from orders;");
}, 60_000);
