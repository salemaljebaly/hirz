import { afterEach, expect, setSystemTime, test } from "bun:test";
import { constants, generateKeyPairSync, privateDecrypt, publicEncrypt, randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSettings } from "@hirz/config";
import { contract } from "@hirz/contracts";
import { newKey, open, type RootKey, seal } from "@hirz/crypto";
import { aws, awsKeysHere, serviceRootKey } from "@hirz/providers";
import { $ } from "bun";
import { Keys } from "../../apps/api/src/core/keys";
import { rootKeyOf, start } from "../../apps/api/src/services";
import { container } from "../support/container";
import { type Client, owner, testServer } from "../support/server";

const base = { DATABASE_URL: "postgres://x@localhost/x", HIRZ_SESSION_SECRET: "x".repeat(32) };
afterEach(() => void setSystemTime());

test("the server refuses to start with a missing, short or known-default root key", () => {
  for (const key of ["", "short", "0".repeat(64), "00112233445566778899aabbccddeeff", "changeme".repeat(4)])
    expect(() => rootKeyOf(readSettings({ ...base, HIRZ_ROOT_KEY: key }))).toThrow();
  expect(() => rootKeyOf(readSettings({ ...base, HIRZ_ROOT_KEY_SERVICE: "paper:drawer" }))).toThrow(
    "has to start with",
  );
});

/** Wraps, unwraps, and proves that a wrapped key opens in its own place only. */
async function works(root: RootKey) {
  const key = newKey();
  const place = { org: "one", version: 1 };
  const wrapped = await root.wrap(key, place);
  expect(await root.unwrap(wrapped, place)).toEqual(key);
  expect(wrapped.includes(key)).toBe(false);
  expect(await root.wrap(key, place)).not.toEqual(wrapped);
  await expect(root.unwrap(wrapped, { org: "two", version: 1 })).rejects.toThrow();
  const changed = Buffer.from(wrapped);
  changed[changed.length - 1]! ^= 1;
  await expect(root.unwrap(changed, place)).rejects.toThrow();
}

const awsEnv = { AWS_ACCESS_KEY_ID: "test", AWS_SECRET_ACCESS_KEY: "test" };
async function localKms() {
  const service = await container("nsmithuk/local-kms:3", { port: 8080 });
  const kms = aws({
    keys: awsKeysHere(awsEnv, "eu-west-1"),
    region: "eu-west-1",
    service: "kms",
    endpoint: service.url,
  });
  const { KeyMetadata } = await kms.json<{ KeyMetadata: { Arn: string } }>("TrentService.CreateKey", {});
  return { ...service, key: `aws:${KeyMetadata.Arn}` };
}

test("AWS: from a key in a file to a key in KMS, every secret stays readable", async () => {
  const kms = await localKms();
  try {
    await works(serviceRootKey(kms.key, awsEnv, { endpoint: kms.url }));
    const server = await testServer();
    const boss = await owner(server);
    await boss.call(contract.projects.create, { body: { name: "Shop" } });
    const place = { environment: "dev" };
    const write = (value: string) =>
      boss.call(contract.secrets.write, { project: "shop", body: { ...place, secrets: [{ name: "KEY", value }] } });
    const read = async (client: Client) =>
      (await client.call(contract.secrets.get, { project: "shop", name: "KEY", query: { ...place, reveal: true } }))
        .value;
    await write("kept");

    Object.assign(process.env, awsEnv);
    const settings = {
      ...server.config,
      HIRZ_ROOT_KEY: undefined,
      HIRZ_ROOT_KEY_SERVICE: kms.key,
      HIRZ_ROOT_KEY_SERVICE_URL: kms.url,
      HIRZ_PREVIOUS_ROOT_KEY: server.rootKey,
    };
    const next = await start(settings);
    expect(await next.keys.moveToCurrentRoot(next.system)).toBe(1);
    const { rows } = await next.system.execute<{ id: string }>("select root_key_id as id from organization_keys");
    expect(rows[0]!.id).toStartWith("aws:");
    // The old key is thrown away, and a server that never saw it reads and writes.
    server.api.services.keys = new Keys(serviceRootKey(kms.key, awsEnv, { endpoint: kms.url }));
    expect(await read(boss)).toBe("kept");
    await write("new");
    expect(await read(boss)).toBe("new");
    await next.stop();
    await server.stop();
  } finally {
    await kms.stop();
  }
}, 90_000);

test("the key service is down: reads go on for the held keys, and a new server says why it does not start", async () => {
  const kms = await localKms();
  const server = await testServer();
  const boss = await owner(server);
  Object.assign(process.env, awsEnv);
  const root = serviceRootKey(kms.key, awsEnv, { endpoint: kms.url });
  const { org } = { org: boss.organization.id };
  const db = server.services.system;
  await db.execute("delete from organization_keys");
  const keys = new Keys(root);
  await keys.startOrganization(db, org);
  const sealed = await keys.sealFor(db, org, "still here", { use: "test" });
  await kms.stop();
  setSystemTime(new Date(Date.now() + 6 * 60_000));
  expect((await keys.openFor(db, org, sealed, { use: "test" })).toString()).toBe("still here");
  setSystemTime(new Date(Date.now() + 2 * 3600_000));
  await expect(keys.openFor(db, org, sealed, { use: "test" })).rejects.toThrow("cannot be reached");
  setSystemTime();
  const settings = { ...server.config, HIRZ_ROOT_KEY_SERVICE: kms.key, HIRZ_ROOT_KEY_SERVICE_URL: kms.url };
  await expect(start(settings)).rejects.toThrow(
    "The root key cannot be used, so the server does not start. AWS cannot be reached.",
  );
  await server.stop();
}, 90_000);

/** Plays the part of a service as its documentation describes it, and refuses anything else. */
function played(answer: (request: Request, url: URL) => Promise<Response | undefined>) {
  return Bun.serve({
    port: 0,
    fetch: async (request) =>
      (await answer(request, new URL(request.url))) ??
      Response.json({ error: { status: "NOT_FOUND" } }, { status: 404 }),
  });
}

test("Google Cloud: with a service account, as its API is described", async () => {
  const inside = newKey();
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const key = "projects/p/locations/global/keyRings/r/cryptoKeys/k";
  const cloud = played(async (request, url) => {
    if (url.pathname === "/token") {
      const form = await request.formData();
      const claims = JSON.parse(Buffer.from(String(form.get("assertion")).split(".")[1]!, "base64url").toString());
      expect(claims.scope).toBe("https://www.googleapis.com/auth/cloud-platform");
      return Response.json({ access_token: "gcp-token", expires_in: 3600 });
    }
    expect(request.headers.get("authorization")).toBe("Bearer gcp-token");
    const body = (await request.json()) as Record<string, string>;
    if (url.pathname === `/v1/${key}:encrypt`)
      return Response.json({
        ciphertext: seal(inside, 1, Buffer.from(body.plaintext!, "base64"), {}).toString("base64"),
      });
    if (url.pathname === `/v1/${key}:decrypt`)
      return Response.json({ plaintext: open(inside, Buffer.from(body.ciphertext!, "base64"), {}).toString("base64") });
  });
  const file = join(mkdtempSync(join(tmpdir(), "hirz-")), "account.json");
  writeFileSync(
    file,
    JSON.stringify({
      client_email: "hirz@p.iam.gserviceaccount.com",
      private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
      token_uri: `${cloud.url}token`,
    }),
  );
  await works(serviceRootKey(`gcp:${key}`, { GOOGLE_APPLICATION_CREDENTIALS: file }, { endpoint: cloud.url.origin }));
  await cloud.stop(true);
});

test("Azure: with an app, and an old key opens with the version that sealed it", async () => {
  const versions = [1, 2].map(() => generateKeyPairSync("rsa", { modulusLength: 2048 }));
  let newest = 0;
  const padding = { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" };
  const cloud = played(async (request, url) => {
    if (url.pathname === "/tenant/oauth2/v2.0/token") {
      expect((await request.formData()).get("scope")).toBe("https://vault.azure.net/.default");
      return Response.json({ access_token: "azure-token", expires_in: 3600 });
    }
    expect(request.headers.get("authorization")).toBe("Bearer azure-token");
    const [, , name, version, action] = url.pathname.split("/");
    const { alg, value } = (await request.json()) as { alg: string; value: string };
    expect([alg, name]).toEqual(["RSA-OAEP-256", "root"]);
    const bytes = Buffer.from(value, "base64url");
    const used = action ? Number(version) : newest;
    const pair = versions[used]!;
    const kid = `https://v.vault.azure.net/keys/root/${used}`;
    if ((action ?? version) === "wrapkey")
      return Response.json({
        kid,
        value: publicEncrypt({ key: pair.publicKey, ...padding }, bytes).toString("base64url"),
      });
    if (action === "unwrapkey")
      return Response.json({
        kid,
        value: privateDecrypt({ key: pair.privateKey, ...padding }, bytes).toString("base64url"),
      });
  });
  const endpoint = cloud.url.origin;
  const env = {
    AZURE_TENANT_ID: "tenant",
    AZURE_CLIENT_ID: "a",
    AZURE_CLIENT_SECRET: "b",
    AZURE_AUTHORITY_HOST: endpoint,
  };
  const root = serviceRootKey("azure:https://v.vault.azure.net/keys/root", env, { endpoint });
  await works(root);
  const [key, place] = [newKey(), { org: "one", version: 1 }];
  const old = await root.wrap(key, place);
  newest = 1;
  expect(await root.unwrap(old, place)).toEqual(key);
  await works(root);
  await cloud.stop(true);
});

test("a hardware module: the key is made inside, may not leave, and works through PKCS#11", async () => {
  const folder = mkdtempSync(join(tmpdir(), "hirz-hsm-"));
  const pin = randomBytes(4).readUInt32BE().toString().padStart(8, "0");
  writeFileSync(join(folder, "pin"), pin, { mode: 0o600 });
  writeFileSync(join(folder, "softhsm2.conf"), `directories.tokendir = ${folder}\nobjectstore.backend = file\n`);
  const env = {
    PATH: process.env.PATH!,
    SOFTHSM2_CONF: join(folder, "softhsm2.conf"),
    PKCS11_MODULE: "/usr/lib/softhsm/libsofthsm2.so",
    PKCS11_TOKEN: "hirz",
    PKCS11_KEY: "01",
    PKCS11_PIN_FILE: join(folder, "pin"),
  };
  await $`softhsm2-util --init-token --free --label hirz --so-pin ${pin} --pin ${pin}`.env(env).quiet();
  await $`pkcs11-tool --module ${env.PKCS11_MODULE} --token-label hirz --login --pin ${pin} --keygen --key-type AES:32 --id 01 --label root --sensitive`
    .env(env)
    .quiet();
  await works(serviceRootKey(`exec:${import.meta.dir}/../../deploy/root-key/pkcs11.sh`, env));
}, 30_000);
