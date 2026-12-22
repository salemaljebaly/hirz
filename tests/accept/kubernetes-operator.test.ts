import { afterAll, beforeAll, expect, test } from "bun:test";
import { contract } from "@hirz/contracts";
import { until } from "../support/cli";
import { operated } from "../support/kubernetes";

let it: Awaited<ReturnType<typeof operated>>;
beforeAll(async () => {
  it = await operated(["injector.enabled=false"]);
  await it.set({ PASSWORD: "one", HOST: "db.example", TOKEN: "abc" });
}, 180_000);
afterAll(() => it?.stop());

const own = (name: string, spec: object, kind = "HirzSecret") =>
  it.cluster.apply({ apiVersion: "hirz.dev/v1", kind, metadata: { name }, spec: { ...it.place, ...spec } });
const condition = async (kind: string, name: string) => (await it.json(kind, name)).status?.conditions?.[0];
const settled = (kind: string, name: string, ready: "True" | "False") =>
  until(async () => {
    const found = await condition(kind, name);
    return found?.status === ready && found;
  }, 30);
const data = async (name: string) => {
  const { data = {} } = await it.json("secret", name);
  return Object.fromEntries(
    Object.entries(data as Record<string, string>).map(([key, value]) => [
      key,
      Buffer.from(value, "base64").toString(),
    ]),
  );
};
const workload = (kind: string, name: string, container: object, pod: object = {}) =>
  it.cluster.apply({
    apiVersion: "apps/v1",
    kind,
    metadata: { name },
    spec: {
      selector: { matchLabels: { app: name } },
      ...(kind === "StatefulSet" && { serviceName: name }),
      template: {
        metadata: { labels: { app: name } },
        spec: {
          terminationGracePeriodSeconds: 0,
          containers: [{ name: "main", image: it.image, command: ["sleep", "100000"], ...container }],
          ...pod,
        },
      },
    },
  });
const env = (name: string, key: string) => ({
  env: [{ name: key, valueFrom: { secretKeyRef: { name, key } } }],
});
const podOf = async (app: string) => {
  const { items } = await it.json("pods", "-l", `app=${app}`);
  const live = items.filter((pod: any) => !pod.metadata.deletionTimestamp);
  return live.length === 1 && live[0].status.containerStatuses?.[0]?.ready
    ? (live[0].metadata.uid as string)
    : undefined;
};
const read = (kind: string, app: string, name: string) =>
  it.cluster.kubectl("exec", `${kind}/${app}`, "--", "printenv", name);

test("On a kind cluster a changed secret restarts only the workloads that use it", async () => {
  await own("shop", { secret: { name: "shop" } });
  await settled("hirzsecret", "shop", "True");
  expect(await data("shop")).toEqual({ HOST: "db.example", PASSWORD: "one", TOKEN: "abc" });

  await workload("Deployment", "by-key", env("shop", "PASSWORD"));
  await workload("StatefulSet", "all-keys", { envFrom: [{ secretRef: { name: "shop" } }] });
  await workload("Deployment", "other-key", env("shop", "HOST"));
  await workload("Deployment", "no-secret", {});
  await workload(
    "Deployment",
    "in-volume",
    { volumeMounts: [{ name: "s", mountPath: "/s" }] },
    { volumes: [{ name: "s", secret: { secretName: "shop" } }] },
  );
  const names = ["by-key", "all-keys", "other-key", "no-secret", "in-volume"];
  const before: Record<string, string> = {};
  for (const name of names) before[name] = await until(() => podOf(name), 60);
  // The operator has seen them once and started none of them again.
  await until(async () => (await it.json("deployment", "by-key")).metadata.annotations["hirz.dev/seen"], 40);

  await it.set({ PASSWORD: "two" });
  await until(async () => (await data("shop")).PASSWORD === "two", 5);
  const after: Record<string, string> = {};
  for (const name of ["by-key", "all-keys"])
    after[name] = await until(async () => {
      const uid = await podOf(name);
      return uid === before[name] ? undefined : uid;
    }, 60);
  expect(await read("deployment", "by-key", "PASSWORD")).toBe("two");
  expect(await read("statefulset", "all-keys", "PASSWORD")).toBe("two");
  // Time for a restart that should not come, more than one whole round.
  await Bun.sleep(12_000);
  for (const name of names) after[name] ??= (await podOf(name))!;
  expect(names.filter((name) => after[name] !== before[name])).toEqual(["by-key", "all-keys"]);
  expect(await podOf("by-key")).toBe(after["by-key"]);
}, 240_000);

test("a template shapes the keys, a mistake is told without a value, and a strange Secret is left alone", async () => {
  const template = { "app.conf": "host={{ HOST }}\npassword={{ PASSWORD | json }}\n", ".pass": "{{ TOKEN | base64 }}" };
  await own("shaped", { secret: { name: "shaped", template, labels: { team: "a" }, annotations: { note: "b" } } });
  await settled("hirzsecret", "shaped", "True");
  expect(await data("shaped")).toEqual({ "app.conf": 'host=db.example\npassword="two"\n', ".pass": "YWJj" });
  expect((await it.json("secret", "shaped")).metadata).toMatchObject({
    labels: { team: "a", "app.kubernetes.io/managed-by": "hirz" },
    annotations: { note: "b" },
  });

  await own("shaped", { secret: { name: "shaped", template: { x: "{{ GONE }}" } } });
  expect((await settled("hirzsecret", "shaped", "False")).message).toContain("there is no secret GONE");
  expect(Object.keys(await data("shaped"))).toEqual([".pass", "app.conf"]);

  await it.cluster.kubectl("create", "secret", "generic", "theirs", "--from-literal=A=mine");
  await own("taker", { secret: { name: "theirs" } });
  expect((await settled("hirzsecret", "taker", "False")).message).toContain("somebody else made");
  expect(await data("theirs")).toEqual({ A: "mine" });
  await own("taker", { secret: { name: "theirs", adopt: true } });
  await settled("hirzsecret", "taker", "True");
  expect(Object.keys(await data("theirs"))).toEqual(["HOST", "PASSWORD", "TOKEN"]);
  await own("second", { secret: { name: "theirs", adopt: true } });
  expect((await settled("hirzsecret", "second", "False")).message).toContain("belongs to taker");

  // A Secret that somebody changed by hand is put right at once.
  await it.cluster.kubectl("patch", "secret", "theirs", "-p", '{"stringData":{"TOKEN":"by hand"}}');
  await until(async () => (await data("theirs")).TOKEN === "abc", 5);

  // The token of a service account goes to no server that the operator was not told of.
  await own("away", { server: "https://elsewhere.example", secret: { name: "away" } });
  expect((await settled("hirzsecret", "away", "False")).message).toContain(
    "does not talk to https://elsewhere.example",
  );
  await own("foreign", { signIn: { machine: it.machine.id }, secret: { name: "foreign" } });
  expect((await settled("hirzsecret", "foreign", "False")).reason).toBe("Refused");
}, 120_000);

test("a Secret of the cluster is sent to Hirz, and only what came from it is deleted there", async () => {
  await it.cluster.kubectl(
    "create",
    "secret",
    "generic",
    "made-here",
    "--from-literal=FROM=cluster",
    "--from-literal=B=2",
  );
  await own("send", { environment: "staging", secret: { name: "made-here" }, deletes: true }, "HirzPush");
  await settled("hirzpush", "send", "True");
  const there = async () => {
    const query = { environment: "staging", reveal: true };
    const { items } = await it.boss.call(contract.secrets.list, { project: it.project.slug, query });
    return Object.fromEntries(items.map(({ name, value }) => [name, value]));
  };
  expect(await there()).toEqual({ B: "2", FROM: "cluster" });
  await it.boss.call(contract.secrets.write, {
    project: it.project.slug,
    body: { environment: "staging", secrets: [{ name: "THEIRS", value: "stays" }] },
  });
  await it.cluster.kubectl("patch", "secret", "made-here", "--type=json", '-p=[{"op":"remove","path":"/data/B"}]');
  await until(async () => !("B" in (await there())), 10);
  expect(await there()).toEqual({ FROM: "cluster", THEIRS: "stays" });
}, 60_000);

test("a Secret goes with its object only when that was asked for", async () => {
  await own("goes", { secret: { name: "goes" }, whenDeleted: "delete" });
  await settled("hirzsecret", "goes", "True");
  await it.cluster.kubectl("delete", "hirzsecret", "goes", "taker");
  await until(async () => !(await it.cluster.kubectl("get", "secret", "goes", "--ignore-not-found")), 10);
  expect(Object.keys(await data("theirs"))).toHaveLength(3);
});

test("Uninstalling leaves the workloads running", async () => {
  await own("extra", { secret: { name: "extra" }, whenDeleted: "delete" });
  await settled("hirzsecret", "extra", "True");
  const names = ["by-key", "all-keys", "other-key", "no-secret", "in-volume"];
  const before = await Promise.all(names.map(podOf));
  const secrets = await it.json("secrets");
  // First the kinds with every object of ours, while the operator still runs. This is the worst order.
  await it.cluster.kubectl("delete", "crd", "hirzsecrets.hirz.dev", "hirzpushes.hirz.dev");
  await Bun.sleep(3000);
  await it.cluster.kubectl("delete", "namespace", "hirz");
  expect(await Promise.all(names.map(podOf))).toEqual(before);
  const left = await it.json("secrets");
  expect(left.items.map((one: any) => [one.metadata.name, one.data])).toEqual(
    secrets.items.map((one: any) => [one.metadata.name, one.data]),
  );
  // A pod that starts later still finds its Secret.
  await it.cluster.kubectl("delete", "pod", "-l", "app=by-key", "--force");
  await until(() => podOf("by-key"), 30);
  expect(await read("deployment", "by-key", "PASSWORD")).toBe("two");
}, 120_000);
