import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { $ } from "bun";
import { canary } from "./agents";
import { scratch } from "./scratch";
import { Client } from "./server";

const { agentServices, bundles, projects, secrets } = contract;
const root = join(import.meta.dir, "../..");
export const project = "shop";

/** A certificate that nobody trusts by itself. */
export async function ownCertificate(folder: string, name: string) {
  const made = ["-nodes", "-days", "2", "-subj", `/CN=${name}`, "-addext", `subjectAltName=DNS:${name}`];
  const kept = ["-keyout", join(folder, "key.pem"), "-out", join(folder, "certificate.pem")];
  await $`openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 ${made} ${kept}`.quiet();
  // The program in a container is somebody else there.
  await $`chmod 755 ${folder} && chmod 644 ${join(folder, "key.pem")}`.quiet();
  return readFileSync(join(folder, "certificate.pem"), "utf8");
}

/** A project with a credential, a service that takes it and the bundle `helper`. */
export async function helperBundle(boss: Client, host: string, ca: string) {
  const key = canary();
  await boss.call(projects.create, { body: { name: "Shop" } });
  const body = { environment: "dev", secrets: [{ name: "API_KEY", value: key }] };
  await boss.call(secrets.write, { project, body });
  const service = await boss.call(agentServices.create, {
    project,
    body: {
      name: "shop",
      kind: "http",
      settings: {
        hosts: [host],
        credential: { type: "bearer", value: { environment: "dev", secret: "API_KEY" } },
        ...{ ca, methods: ["GET", "POST"], paths: ["/v1"] },
      },
    },
  });
  await boss.call(bundles.create, { project, body: { name: "helper", services: [service.id] } });
  return key;
}

/** The whole of compose.yaml with the proxy for agents, and an API that repeats what it is sent. */
export async function composed() {
  const folder = scratch("hirz-composed");
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const name = `hirz-agents-${port}`;
  const url = `http://localhost:${port}`;
  const files = [join(root, "compose.yaml"), join(folder, "test.json")];
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    COMPOSE_FILE: files.join(":"),
    COMPOSE_PROJECT_NAME: name,
    COMPOSE_PROGRESS: "quiet",
    HIRZ_URL: url,
    HIRZ_PROXY_PORT: String(port + 1),
    HIRZ_PROXY_ALLOW: "internet,shop.test",
    ...(process.env.NODE_EXTRA_CA_CERTS && { HIRZ_BUILD_CA: process.env.NODE_EXTRA_CA_CERTS }),
  };
  const compose = (...args: string[]) => $`docker compose --profile agents ${args}`.env(env).quiet();
  const proxy = process.env.HTTPS_PROXY;
  const build = proxy && { build: { network: "host", args: { HTTPS_PROXY: proxy } } };
  const certificate = await ownCertificate(folder, "shop.test");
  const services = {
    // Only for this test: the server without the dashboard before it.
    api: { ...build, ports: [`0.0.0.0:${port}:4000`] },
    worker: { ...build },
    proxy: { ...build },
    shop: {
      image: "oven/bun:1.5.0-alpine",
      command: "bun /shop.ts",
      volumes: [`${root}/tests/support/hostile/shop.ts:/shop.ts:ro`, `${folder}:/tls:ro`],
      networks: { default: { aliases: ["shop.test"] } },
    },
  };
  writeFileSync(join(folder, "test.json"), JSON.stringify({ services }));
  const stop = async () => void (await compose("down", "-v", "--remove-orphans").nothrow());
  try {
    await compose("up", "-d", "--build", "--wait", "database", "api", "worker", "proxy", "shop");
    const boss = new Client(url, url);
    await boss.signUp("Boss");
    await boss.call(contract.organizations.create, { body: { name: "Home" } });
    const key = await helperBundle(boss, "shop.test:8443", certificate);
    return { folder, port, name, url, env, compose, boss, key, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
export type Composed = Awaited<ReturnType<typeof composed>>;
