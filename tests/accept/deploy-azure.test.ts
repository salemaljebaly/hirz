import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { $ } from "bun";
import { bicep } from "../support/bicep";
import { cloudStory } from "../support/cloud-story";
import { container } from "../support/container";
import { internet } from "../support/linux-server";
import { scratch } from "../support/scratch";

/**
 * The button of Azure: the template by the compiler of Microsoft, and what it
 * runs on a machine with the storage emulator of Microsoft. A live account is
 * still needed to see that the portal takes it and that the real services agree.
 */
const folder = join(import.meta.dir, "../../deploy/azure");
const file = readFileSync(join(folder, "hirz.json"), "utf8");
type Resource = {
  type: string;
  resources?: Resource[] | Record<string, Resource>;
  properties: any;
  resourceGroup?: string;
};
const all = (resources: Resource["resources"]): Resource[] => Object.values(resources ?? {});
let net: Awaited<ReturnType<typeof internet>>;
beforeAll(async () => {
  net = await internet("203.0.113");
  await net.publish("0.1.0");
}, 400_000);
afterAll(() => net?.stop(), 120_000);

test("the template is what the sources say, and the compiler has nothing against it", async () => {
  const made = await bicep(join(folder, "hirz.bicep"));
  expect(made.said).toBe("");
  // `bun tools/azure.ts` writes it.
  expect(JSON.parse(made.template)).toEqual(JSON.parse(file));
}, 60_000);

const parts = all((JSON.parse(file) as Resource).resources).filter((one) => one.type.endsWith("/deployments"));
const inside = (one: Resource) =>
  all(one.properties.template.resources).map((each) => each.type.split("/").slice(0, 2).join("/"));

test("what a new server needs is in a group of its own, and the server is not", () => {
  const kept = parts.filter((one) => one.resourceGroup!.includes("-backups"));
  const gone = parts.filter((one) => !one.resourceGroup!.includes("-backups"));
  expect(new Set(kept.flatMap(inside))).toEqual(
    new Set([
      "Microsoft.Storage/storageAccounts",
      "Microsoft.KeyVault/vaults",
      "Microsoft.Authorization/roleAssignments",
    ]),
  );
  expect(gone.flatMap(inside)).toContain("Microsoft.Compute/virtualMachines");
  expect(gone.flatMap(inside)).not.toContain("Microsoft.Storage/storageAccounts");
});

test("the machine ends in a sign-in page, and a new one goes on from the storage", async () => {
  // The storage emulator takes signed-in callers over https only, with a certificate of the test.
  const tls = scratch("hirz-azure");
  await $`openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=localhost -keyout ${join(tls, "key.pem")} -out ${join(tls, "cert.pem")}`.quiet();
  await $`chmod 755 ${tls} && chmod 644 ${join(tls, "key.pem")}`.quiet();
  const insecure = { tls: { rejectUnauthorized: false } };
  const storage = await container("mcr.microsoft.com/azure-storage/azurite:latest", {
    port: 10000,
    args: ["-v", `${tls}:/tls:ro`],
    command: [
      ...["azurite-blob", "--blobHost", "0.0.0.0", "--oauth", "basic", "--skipApiVersionCheck"],
      ...["--cert", "/tls/cert.pem", "--key", "/tls/key.pem"],
    ],
    ready: (at) => fetch(`https://${at}/`, insecure).then(() => true),
  });
  const kept = new Map<string, string>();
  const token = (resource: string) => {
    const now = Math.floor(Date.now() / 1000);
    const iss = "https://sts.windows.net/00000000-0000-0000-0000-000000000000/";
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    return `${part({ alg: "HS256", typ: "JWT" })}.${part({ aud: resource, iss, iat: now, nbf: now - 60, exp: now + 3600 })}.c2ln`;
  };
  let refusals = 3;
  const cloud = Bun.serve({
    hostname: net.here,
    port: 0,
    maxRequestBodySize: 1_000_000_000,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/identity") {
        const resource = url.searchParams.get("resource")!;
        return Response.json({ access_token: token(resource), expires_in: 3600 });
      }
      if (url.pathname.startsWith("/secrets/")) {
        // A right that was just given is not known everywhere at once.
        if (refusals-- > 0) return Response.json({ error: { code: "Forbidden" } }, { status: 403 });
        if (request.method === "PUT") kept.set(url.pathname, (await request.json()).value);
        const value = kept.get(url.pathname);
        return value ? Response.json({ value }) : Response.json({ error: { code: "SecretNotFound" } }, { status: 404 });
      }
      const headers = new Headers(request.headers);
      headers.delete("host");
      const { method } = request;
      const body = method === "PUT" ? await request.arrayBuffer() : undefined;
      return fetch(`https://${storage.address}${url.pathname}${url.search}`, {
        method,
        headers,
        ...(body && { body }),
        ...insecure,
      });
    },
  });
  try {
    const account = `${cloud.url.origin}/devstoreaccount1`;
    const headers = { authorization: `Bearer ${token("https://storage.azure.com/")}`, "x-ms-version": "2025-11-05" };
    const made = await fetch(`${account}/backups?restype=container`, { method: "PUT", headers });
    expect(made.status).toBe(201);

    const code = crypto.randomUUID().replaceAll("-", "");
    const text = /base64\(format\('([\s\S]*?)', parameters\('setupCode'\)/.exec(
      parts
        .map((one) => JSON.stringify(one))
        .join("")
        .replaceAll("\\n", "\n")
        .replaceAll('\\"', '"'),
    )![1]!;
    await cloudStory(net, {
      script: async (address) => {
        const values = [
          code,
          `--address ${address}`,
          "https://hirz1234.blob.core.windows.net/backups",
          "https://hirz-1234.vault.azure.net/secrets/root-key",
        ];
        return text.replaceAll("''", "'").replace(/\{(\d)\}/g, (_, i) => values[i]!);
      },
      clouds: {
        AZURE_STORAGE_URL: account,
        AZURE_KEY_VAULT_URL: cloud.url.origin,
        IDENTITY_ENDPOINT: `${cloud.url.origin}/identity`,
        IDENTITY_HEADER: "x",
      },
      link: (said) => {
        const link = /https:\/\/\S+#setup=\w+/.exec(said)![0];
        expect(link).toEndWith(code);
        return link;
      },
      rootKey: async () => kept.get("/secrets/root-key")!,
    });
  } finally {
    await cloud.stop(true);
    await storage.stop();
  }
}, 600_000);
