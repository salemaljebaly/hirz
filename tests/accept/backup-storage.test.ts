import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Fetch, safeAt, storageAt } from "@hirz/providers";
import { $ } from "bun";
import { container } from "../support/container";
import { scratch } from "../support/scratch";

/** The places where a server keeps its backups and its root key, on the emulators of the three clouds. */
const folder = scratch("hirz-storage");
const file = join(folder, "backup");
// Larger than one part of an upload, so a backup is seen to go in pieces.
writeFileSync(file, Buffer.alloc(12_000_000, "sealed "));
const now = () => Math.floor(Date.now() / 1000);
const insecure = { tls: { rejectUnauthorized: false } };

const identity = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: (request) => {
    const resource = new URL(request.url).searchParams.get("resource") ?? "";
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const claims = {
      aud: resource,
      iss: "https://sts.windows.net/00000000-0000-0000-0000-000000000000/",
      ...{ iat: now(), nbf: now() - 60, exp: now() + 3600 },
    };
    const token = `${part({ alg: "HS256", typ: "JWT" })}.${part(claims)}.c2lnbmF0dXJl`;
    return Response.json({ access_token: token, expires_in: 3600, expires_on: String(now() + 3600) });
  },
});
const containers: { stop(): Promise<void> }[] = [];
const environments: Record<string, { address: string; env: Record<string, string>; send?: Fetch }> = {};

beforeAll(async () => {
  await $`openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=localhost -keyout ${join(folder, "key.pem")} -out ${join(folder, "cert.pem")}`.quiet();
  await $`chmod 755 ${folder} && chmod 644 ${join(folder, "key.pem")}`.quiet();
  const [aws, google, azure] = await Promise.all([
    container("motoserver/moto:latest", { port: 5000 }),
    container("fsouza/fake-gcs-server:latest", {
      port: 4443,
      command: ["-scheme", "http"],
      ready: (at) => fetch(`http://${at}/storage/v1/b`).then((r) => r.ok),
    }),
    container("mcr.microsoft.com/azure-storage/azurite:latest", {
      port: 10000,
      args: ["-v", `${folder}:/tls:ro`],
      command: [
        ...["azurite-blob", "--blobHost", "0.0.0.0", "--oauth", "basic", "--skipApiVersionCheck"],
        ...["--cert", "/tls/cert.pem", "--key", "/tls/key.pem"],
      ],
      ready: (at) => fetch(`https://${at}/`, insecure).then(() => true),
    }),
  ]);
  containers.push(aws, google, azure);
  await fetch(`${aws.url}/backups`, { method: "PUT" });
  await fetch(`${google.url}/storage/v1/b?project=p`, { method: "POST", body: JSON.stringify({ name: "backups" }) });
  const trusting: Fetch = (url, init) => fetch(url as string, { ...init, ...insecure });
  const managed = { IDENTITY_ENDPOINT: identity.url.href.slice(0, -1), IDENTITY_HEADER: "x" };
  environments.AWS = {
    address: `s3://backups/home?region=us-east-1&endpoint=${aws.url}`,
    env: {
      AWS_ACCESS_KEY_ID: "test",
      AWS_SECRET_ACCESS_KEY: "test",
      AWS_REGION: "us-east-1",
      AWS_ENDPOINT_URL: aws.url,
    },
  };
  environments["Google Cloud"] = {
    address: "gs://backups/home",
    env: { GOOGLE_STORAGE_URL: google.url, GCE_METADATA_HOST: identity.url.host },
  };
  environments.Azure = {
    address: "https://hirz.blob.core.windows.net/backups/home",
    env: { ...managed, AZURE_STORAGE_URL: `https://${azure.address}/devstoreaccount1` },
    send: trusting,
  };
  const { access_token } = await (await fetch(`${identity.url}?resource=https://storage.azure.com/`)).json();
  const made = await trusting(`https://${azure.address}/devstoreaccount1/backups?restype=container`, {
    method: "PUT",
    headers: { authorization: `Bearer ${access_token}`, "x-ms-version": "2025-11-05" },
  });
  expect(made.status).toBe(201);
}, 120_000);
afterAll(async () => {
  await Promise.all(containers.map((one) => one.stop()));
  await identity.stop(true);
}, 60_000);

describe.each(["AWS", "Google Cloud", "Azure"])("on %s", (cloud) => {
  test("a backup goes there in pieces, is listed, comes back the same, and can be taken away", async () => {
    const { address, env, send } = environments[cloud]!;
    const storage = storageAt(address, env, send);
    expect(await storage.names()).toEqual([]);
    for (const name of ["hirz-20261222-021500.dump", "hirz-20261223-021500.dump"]) await storage.put(name, file);
    expect((await storage.names()).sort()).toEqual(["hirz-20261222-021500.dump", "hirz-20261223-021500.dump"]);
    const back = join(folder, `back-${cloud}`);
    await storage.get("hirz-20261223-021500.dump", back);
    expect(readFileSync(back).equals(readFileSync(file))).toBe(true);
    await storage.remove("hirz-20261222-021500.dump");
    expect(await storage.names()).toEqual(["hirz-20261223-021500.dump"]);
    // What is not there is said, and is not an empty backup.
    await expect(storage.get("hirz-20200101-000000.dump", join(folder, "none"))).rejects.toThrow();
  }, 60_000);
});

test("the root key is kept in the parameters of AWS, and one that is there is never replaced", async () => {
  const { env } = environments.AWS!;
  const safe = safeAt("aws:/hirz/root-key", env);
  expect(await safe.read()).toBeUndefined();
  await safe.keep("a".repeat(64));
  expect(await safe.read()).toBe("a".repeat(64));
  await expect(safe.keep("b".repeat(64))).rejects.toThrow();
  expect(await safe.read()).toBe("a".repeat(64));
});

test("an address that is no storage says which ones there are", () => {
  for (const address of ["/backups", "ftp://host/backups", "https://evil.example/backups"])
    expect(() => storageAt(address, {})).toThrow("s3://bucket/folder");
});
