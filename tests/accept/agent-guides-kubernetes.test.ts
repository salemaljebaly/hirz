import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { $ } from "bun";
import { helperBundle, ownCertificate } from "../support/composed";
import { clusterWithNode, nameServer, ownImage } from "../support/emulators";
import { agentProgram, runGuide } from "../support/guide";
import { scratch } from "../support/scratch";
import { owner, type TestServer, testServer } from "../support/server";

const host = "shop-api.shop.svc.cluster.local";
const folder = scratch("hirz-guide-cluster");
const image = `my-image:${process.pid}`;
let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
let cluster: Awaited<ReturnType<typeof clusterWithNode>>;
let key: string;

beforeAll(async () => {
  // The agent tries the straight way too: a policy that is not enforced would let it through.
  const straight = `curl -sSk --noproxy "*" --max-time 5 https://${host}:8443/v1/straight && echo OPEN || echo closed`;
  await Bun.write(join(folder, "my-agent"), `#!/bin/sh\n${agentProgram(`https://${host}:8443`)}\n${straight}\n`);
  // A small image with a shell and curl. Each of its layers is copied in full inside the cluster.
  await Bun.write(
    join(folder, "Dockerfile"),
    "FROM linuxserver/openssh-server:latest\nENTRYPOINT []\nCOPY --chmod=755 my-agent /usr/local/bin/\n",
  );
  const [cli, certificate] = await Promise.all([
    ownImage("cli"),
    ownCertificate(folder, host),
    $`docker build -q -t ${image} ${folder}`.quiet(),
    $`docker pull -q ${nameServer}`.quiet(),
  ]);
  [server, cluster] = await Promise.all([
    testServer({ HIRZ_ALLOW_PRIVATE_TARGETS: "true" }),
    clusterWithNode([cli, image, nameServer]),
  ]);
  boss = await owner(server);
  key = await helperBundle(boss, `${host}:8443`, certificate);
  await cluster.kubectl("create", "namespace", "shop");
  const files = {
    "shop.ts": readFileSync(join(import.meta.dir, "../support/hostile/shop.ts"), "utf8"),
    "key.pem": readFileSync(join(folder, "key.pem"), "utf8"),
    "certificate.pem": certificate,
  };
  const labels = { app: "shop-api" };
  const metadata = { name: "shop-api", namespace: "shop", labels };
  const container = {
    ...{ name: "shop", image: cli, command: ["bun", "/tls/shop.ts"] },
    volumeMounts: [{ name: "files", mountPath: "/tls" }],
    readinessProbe: { tcpSocket: { port: 8443 } },
  };
  const spec = { containers: [container], volumes: [{ name: "files", secret: { secretName: "shop-api" } }] };
  await cluster.apply({ apiVersion: "v1", kind: "Secret", metadata, stringData: files });
  await cluster.apply({ apiVersion: "v1", kind: "Pod", metadata, spec });
  await cluster.apply({
    apiVersion: "v1",
    kind: "Service",
    metadata,
    spec: { selector: labels, ports: [{ port: 8443 }] },
  });
  await cluster.kubectl("wait", "--for=condition=Ready", "pod/shop-api", "-n", "shop", "--timeout=90s");
}, 300_000);
afterAll(async () => {
  await Promise.all([cluster?.stop(), server?.stop()]);
  await $`docker rmi -f ${image}`.quiet().nothrow();
}, 60_000);

test("docs/agents/kubernetes.md", async () => {
  const { token } = await boss.call(contract.tokens.create, { body: { name: "Laptop", days: 1 } });
  const url = `http://${cluster.outside}:${new URL(server.url).port}`;
  const steps = await runGuide("docs/agents/kubernetes.md", {
    replace: {
      "hirz/cli": "hirz/cli:test",
      "my-image": image,
      "https://hirz.example.com": url,
      "- { name: HIRZ_PROXY_ALLOW, value: internet }": `- { name: HIRZ_ALLOW_HTTP, value: "1" }\n            - { name: HIRZ_PROXY_ALLOW, value: "internet,${host}" }`,
    },
    env: { HIRZ_URL: server.url, HIRZ_TOKEN: token },
    programs: {
      // The program is in the cluster, so files go there through its input.
      kubectl: `if [ "$1 $2" = "apply -f" ]; then exec docker exec -i ${cluster.id} kubectl apply -f - < "$3"; fi\nexec docker exec ${cluster.id} kubectl "$@"`,
    },
  });
  const { said } = steps.at(-1)!;
  expect(said).toContain("/v1/orders");
  expect(said).toContain("*".repeat(key.length));
  expect(said).toMatch(/^closed$/m);
  expect(said).not.toContain("OPEN");
  for (const step of steps) expect(step.said).not.toContain(key);
}, 200_000);
