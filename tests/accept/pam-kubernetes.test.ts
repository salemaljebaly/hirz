import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { $ } from "bun";
import { dueSessions } from "../../apps/api/src/modules/accounts/ends";
import { endLease } from "../../apps/api/src/modules/dynamic/engine";
import { accountRoom } from "../support/accounts";
import { clusterWithNode, kubernetesImage } from "../support/emulators";
import { owner, type TestServer, testServer } from "../support/server";

const { connections, dynamic, folders, projects, accountSessions } = contract;
let server: TestServer;
let boss: Awaited<ReturnType<typeof owner>>;
let project: string;
let cluster: Awaited<ReturnType<typeof clusterWithNode>>;
let room: ReturnType<typeof accountRoom>;
const image = "rancher/mirrored-library-busybox:1.37.0";
beforeAll(async () => {
  [cluster, server] = await Promise.all([clusterWithNode([image]), testServer({ HIRZ_ALLOW_PRIVATE_TARGETS: "true" })]);
  boss = await owner(server, "Boss");
  project = (await boss.call(projects.create, { body: { name: "Shop" } })).slug;
  room = accountRoom({ boss, project, server }, "/k8s");
  await cluster.kubectl("create", "namespace", "shop");
  await cluster.kubectl("create", "serviceaccount", "hirz");
  await cluster.kubectl(
    "create",
    "clusterrolebinding",
    "hirz",
    "--clusterrole=cluster-admin",
    "--serviceaccount=default:hirz",
  );
  await cluster.kubectl("create", "configmap", "greeting", "-n", "shop", "--from-literal=word=hello");
  await cluster.kubectl(
    "run",
    "web",
    "-n",
    "shop",
    `--image=${image}`,
    "--image-pull-policy=Never",
    "--",
    "sleep",
    "3600",
  );
  await cluster.kubectl("wait", "--for=condition=Ready", "pod/web", "-n", "shop", "--timeout=90s");
  const connection = await boss.call(connections.create, {
    body: {
      ...{ kind: "kubernetes", name: "Cluster" },
      settings: { url: cluster.host, ca: cluster.ca, token: await cluster.token("hirz") },
    },
  });
  await boss.call(folders.create, { project, body: { environment: "dev", path: "/k8s" } });
  await boss.call(dynamic.create, {
    project,
    body: {
      ...{ name: "shop-admin", kind: "kubernetes", connection: connection.id, environment: "dev", path: "/k8s" },
      settings: { namespace: "shop", role: "ClusterRole/admin" },
    },
  });
}, 240_000);
afterAll(async () => {
  room?.close();
  await Promise.all([server?.stop(), cluster?.stop()]);
}, 60_000);

test("kubectl works through a session, and its token ends with it", async () => {
  const { id: template } = await room.template({ never: ["DELETE *", "* rm *"] });
  const token = { dynamic: "shop-admin", part: "token" };
  const made = await room.add(
    ...(["cluster", "kubernetes", { url: cluster.host, ca: cluster.ca, namespace: "shop", token }] as const),
    { template },
  );
  expect(made).toMatchObject({ health: "works", changes: "lease" });
  const { session, token: own } = await room.start("cluster");
  const { port } = await room.door(own);
  const kubectl = async (...args: string[]) => {
    const all = [`--server=http://127.0.0.1:${port}`, "-n", "shop", ...args];
    const done = await $`docker run --rm --network host --entrypoint kubectl ${kubernetesImage} ${all}`
      .quiet()
      .nothrow();
    return { code: done.exitCode, out: done.stdout.toString(), error: done.stderr.toString() };
  };
  expect(await kubectl("get", "configmap", "greeting", "-o", "jsonpath={.data.word}")).toMatchObject({ out: "hello" });
  const { out, error } = await kubectl("exec", "web", "--", "sh", "-c", "echo from-$((40+2)); echo bad >&2");
  expect(out).toBe("from-42\n");
  expect(error).toContain("bad");
  // It has the rights of the role, and no others.
  expect((await kubectl("get", "nodes")).error).toContain("forbidden");
  expect((await kubectl("delete", "configmap", "greeting")).error).toContain("not allowed");
  expect(await cluster.kubectl("get", "configmap", "greeting", "-n", "shop", "-o", "name")).toContain("greeting");

  // Somebody watches the pod when the session ends.
  const follows = kubectl("exec", "web", "--", "sh", "-c", "while true; do echo tick; sleep 0.2; done");
  await Bun.sleep(3000);
  const from = performance.now();
  await boss.call(accountSessions.end, { project, session: session.id });
  expect((await follows).out).toContain("tick");
  expect(performance.now() - from).toBeLessThan(3000);
  expect((await kubectl("get", "pods")).code).not.toBe(0);

  const { said } = await room.recording(session.id);
  expect(said("request").toString()).toContain("/api/v1/namespaces/shop/configmaps/greeting");
  expect(said("out").toString()).toContain("from-42");
  expect(said("out").toString()).toContain("tick");
  expect(said("refused").toString()).toContain("DELETE *");

  const left = await server.database.system.query.leases.findMany();
  for (const { id } of left) await endLease(server.services, { id });
  await dueSessions(server.services);
  // The account of the session is gone, and its token with it.
  expect(await cluster.kubectl("get", "serviceaccounts", "-n", "shop", "-o", "name")).toBe("serviceaccount/default");
}, 120_000);
