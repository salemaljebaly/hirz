import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { $ } from "bun";
import { until } from "../support/cli";
import { clusterWithNode, nameServer, ownImage, provisioner } from "../support/emulators";
import { runGuide } from "../support/guide";
import { scratch } from "../support/scratch";
import { Client } from "../support/server";

const root = join(import.meta.dir, "../..");
const door = 20_000 + Math.floor(Math.random() * 20_000);
const url = `http://localhost:${door}`;
let cluster: Awaited<ReturnType<typeof clusterWithNode>>;
let boss: Client;
let config: string;
const small = { requests: { cpu: "10m", memory: "64Mi" } };
const values = {
  url,
  image: { tag: "test" },
  settings: { HIRZ_ALLOW_PRIVATE_TARGETS: "true" },
  trustedProxies: 0,
  api: { resources: small },
  worker: { resources: small },
  web: { resources: small, service: { type: "NodePort", nodePort: 30_080 } },
  database: { size: "1Gi", resources: small },
  backup: { size: "1Gi" },
};
const helm = process.env.HELM ?? Bun.which("helm")!;
const page = "docs/deploy/kubernetes.md";
const folder = scratch("hirz-helm");
/** Runs one part of the guide against this cluster. */
const follow = (part: string, replace: Record<string, string> = {}) => {
  const programs = {
    helm: `exec ${helm} --kubeconfig ${config} "$@"`,
    kubectl: `exec ${Bun.which("docker")} exec ${cluster.id} kubectl "$@"`,
  };
  const chart: Record<string, string> =
    part === "Remove it" ? {} : { "deploy/kubernetes/server": join(root, "deploy/kubernetes/server") };
  return runGuide(page, { part, folder, programs, replace: { ...chart, ...replace } });
};
const install = () => {
  const { url: _, ...others } = values;
  const mine = Object.entries(others).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
  return follow("Install", { "url: https://secrets.example.com": [`url: ${url}`, ...mine].join("\n") });
};
const deploy = async (more: object = {}) => {
  const file = join(scratch("hirz-values"), "values.json");
  writeFileSync(file, JSON.stringify({ ...values, ...more }));
  await $`${helm} --kubeconfig ${config} -n hirz upgrade hirz deploy/kubernetes/server -f ${file}`.cwd(root).quiet();
};
const ready = (what: string) => cluster.kubectl("rollout", "status", what, "-n", "hirz", "--timeout=150s");
const pods = async (part: string): Promise<any[]> => {
  const label = `app.kubernetes.io/component=${part}`;
  return JSON.parse(await cluster.kubectl("get", "pods", "-n", "hirz", "-l", label, "-o", "json")).items;
};
const names = async (part: string) => (await pods(part)).map((pod) => pod.metadata.name as string);
const primary = async () =>
  (await pods("database")).find((pod) => pod.metadata.labels["hirz.dev/role"] === "primary")?.metadata.name as string;

beforeAll(async () => {
  const images = await Promise.all(["server", "web", "tools", "database"].map(ownImage));
  cluster = await clusterWithNode([...images, nameServer, ...provisioner], ["-p", `127.0.0.1:${door}:30080`]);
  config = join(scratch("hirz-kubeconfig"), "config");
  const text = await cluster.run("cat", "/etc/rancher/k3s/k3s.yaml");
  writeFileSync(config, text.replace("https://127.0.0.1:6443", cluster.host), { mode: 0o600 });
  await install();
  expect(readFileSync(join(folder, "root-key.txt"), "utf8")).toMatch(/^[0-9a-f]{64}$/);
  await ready("deployment/hirz-worker");
  boss = new Client(url, url);
  await boss.signUp("Boss");
  await boss.call(contract.organizations.create, { body: { name: "Home" } });
  await boss.call(contract.projects.create, { body: { name: "Shop" } });
}, 400_000);
afterAll(() => cluster?.stop(), 60_000);

/** Writes one secret after another for as long as it runs, and remembers what was confirmed. */
function writer() {
  const confirmed: string[] = [];
  let [running, last, longest, failed] = [true, Date.now(), 0, 0];
  const loop = async (who: number) => {
    for (let i = 0; running; i++) {
      const name = `W${who}_${i}`;
      const body = { environment: "dev", secrets: [{ name, value: `value-${name}` }] };
      const saved = await Promise.race([
        boss.call(contract.secrets.write, { project: "shop", body }).then(
          () => true,
          () => false,
        ),
        Bun.sleep(12_000).then(() => false),
      ]);
      if (saved) {
        confirmed.push(name);
        longest = Math.max(longest, Date.now() - last);
        last = Date.now();
      } else {
        failed++;
        await Bun.sleep(100);
      }
    }
  };
  const loops = [0, 1, 2].map(loop);
  return {
    confirmed,
    count: () => confirmed.length,
    async stop() {
      running = false;
      await Promise.all(loops);
      return { longest, failed };
    },
  };
}
/** Every member is there and answers. */
const whole = (part: string, count: number) =>
  until(async () => {
    const found = await pods(part);
    return (
      found.length === count &&
      found.every((pod) => !pod.metadata.deletionTimestamp && pod.status.containerStatuses?.every((c: any) => c.ready))
    );
  }, 120);
const kept = async () => {
  const all = await boss.call(contract.secrets.list, { project: "shop", query: { environment: "dev", reveal: true } });
  return new Map(all.items.map((item) => [item.name, item.value]));
};

test.skipIf(!!process.env.QUICK)(
  "killing any one pod during a write loop loses no confirmed write",
  async () => {
    const loop = writer();
    await until(() => loop.count() > 20, 30);
    const back: Record<string, number> = {};
    for (const what of ["api", "worker", "web", "follower", "primary", "primary, without a goodbye"]) {
      const [database, leader] = [/^(follower|primary)/.test(what), await primary()];
      const part = database ? "database" : what;
      const all = await names(part);
      const one = what.startsWith("primary") ? leader : all.find((name) => name !== leader)!;
      const [before, at] = [loop.count(), Date.now()];
      // The processes end at once, as when somebody pulls the plug. Nothing is handed over.
      if (what.includes("goodbye"))
        await cluster.run(
          "sh",
          "-c",
          `kill -9 $(for p in /proc/[0-9]*; do grep -qs "^${one}$" $p/root/etc/hostname && echo \${p#/proc/}; done)`,
        );
      await cluster.kubectl("delete", "pod", one, "-n", "hirz", "--grace-period=0", "--force", "--wait=false");
      await until(() => loop.count() > before + 20, 90);
      back[what] = Date.now() - at;
      await whole(part, all.length);
    }
    const { longest: gap, failed } = await loop.stop();
    console.info(`${loop.count()} writes confirmed, ${failed} failed, longest without one ${gap} ms`, back);
    const there = await kept();
    expect(loop.confirmed.filter((name) => there.get(name) !== `value-${name}`)).toEqual([]);
    expect(gap).toBeLessThan(45_000);
  },
  400_000,
);

test("a new version comes in while people write, and none of them notices", async () => {
  const keys = await cluster.kubectl("get", "secret", "hirz-keys", "-n", "hirz", "-o", "jsonpath={.data}");
  const loop = writer();
  await deploy({ settings: { ...values.settings, LOG_LEVEL: "warn" } });
  await Promise.all(["api", "worker"].map((part) => ready(`deployment/hirz-${part}`)));
  const { failed } = await loop.stop();
  expect({ failed, some: loop.count() > 20 }).toEqual({ failed: 0, some: true });
  expect(await cluster.kubectl("get", "secret", "hirz-keys", "-n", "hirz", "-o", "jsonpath={.data}")).toBe(keys);
}, 200_000);

test("a backup is put back as the guide says, and a removal leaves the data, the keys and the backups", async () => {
  const write = (value: string) =>
    boss.call(contract.secrets.write, {
      project: "shop",
      body: { environment: "dev", secrets: [{ name: "DAY", value }] },
    });
  await write("one");
  // The guide names a backup that its reader has from some night.
  await cluster.kubectl("create", "job", "earlier", "--from=cronjob/hirz-backup", "-n", "hirz");
  await cluster.kubectl("wait", "--for=condition=complete", "job/earlier", "-n", "hirz", "--timeout=90s");
  const earlier = /hirz-\d+-\d+\.dump/.exec(await cluster.kubectl("logs", "job/earlier", "-n", "hirz"))![0];
  await write("two");
  const said = await follow("Back up and put back", { "hirz-20261222-021500.dump": earlier });
  expect(said[0]!.said).toContain("Saved hirz-");
  const day = () =>
    kept().then(
      (all) => all.get("DAY"),
      () => undefined,
    );
  expect(await until(day, 30)).toBe("one");

  await $`${helm} --kubeconfig ${config} -n hirz uninstall hirz --wait`.quiet();
  const left = await cluster.kubectl("get", "secret,pvc", "-n", "hirz", "-o", "name");
  for (const name of ["secret/hirz-keys", "hirz-backups", "data-hirz-database-0"]) expect(left).toContain(name);
  await install();
  expect(await until(day, 30)).toBe("one");
  await follow("Remove it");
  expect(await cluster.kubectl("get", "namespaces", "-o", "name")).not.toContain("namespace/hirz");
}, 400_000);
