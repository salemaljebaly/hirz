import { afterAll, beforeAll, expect, test } from "bun:test";
import { until } from "../support/cli";
import { samples } from "../support/guide";
import { operated } from "../support/kubernetes";
import { storageDriver } from "../support/storage-driver";

let it: Awaited<ReturnType<typeof operated>>;
const value = `in-memory-only-${crypto.randomUUID()}`;
beforeAll(async () => {
  const driver = await storageDriver();
  it = await operated(["csi.enabled=true"], driver.args);
  await it.cluster.apply(driver.manifest);
  await it.set({ PASSWORD: value, HOST: "db.example" });
}, 240_000);
afterAll(() => it?.stop());

const pod = (name: string, spec: object, metadata: object = {}) =>
  it.cluster.apply({
    apiVersion: "v1",
    kind: "Pod",
    metadata: { name, ...metadata },
    spec: {
      serviceAccountName: "app",
      terminationGracePeriodSeconds: 0,
      containers: [{ name: "main", image: it.image, command: ["sleep", "100000"] }],
      ...spec,
    },
  });
const wishes = (more: Record<string, string> = {}) => ({
  labels: { "hirz.dev/inject": "true" },
  annotations: Object.fromEntries(
    Object.entries({ machine: it.machine.id, project: it.project.slug, environment: "dev", ...more }).map(
      ([name, text]) => [`hirz.dev/${name}`, text],
    ),
  ),
});
const ready = (name: string) => it.cluster.kubectl("wait", "--for=condition=Ready", `pod/${name}`, "--timeout=60s");
const inside = (name: string, ...command: string[]) => it.cluster.kubectl("exec", name, "-c", "main", "--", ...command);
/** Nowhere in the cluster's own store, neither as it is nor encoded. */
const nowhereInTheCluster = async () => {
  const all = await it.cluster.kubectl("get", "secrets,configmaps,pods,events", "-A", "-o", "yaml");
  for (const text of [value, Buffer.from(value).toString("base64")]) expect(all).not.toContain(text);
};

test("The value is in the pod's memory volume and in no Kubernetes Secret", async () => {
  const template = "url=postgres://app:{{ PASSWORD | url }}@{{ HOST }}/shop\n";
  // The first container of the pod itself already finds the files.
  const initContainers = [{ name: "early", image: it.image, command: ["cat", "/hirz/secrets/db.conf"] }];
  await pod("files", { initContainers }, wishes({ "template.db.conf": template, file: "all.json", format: "json" }));
  await ready("files");
  expect(await inside("files", "cat", "/hirz/secrets/db.conf")).toBe(`url=postgres://app:${value}@db.example/shop`);
  expect(JSON.parse(await inside("files", "cat", "/hirz/secrets/all.json"))).toEqual({
    PASSWORD: value,
    HOST: "db.example",
  });
  expect(await it.cluster.kubectl("logs", "files", "-c", "early")).toContain(value);
  expect(await inside("files", "sh", "-c", "grep ' /hirz/secrets ' /proc/mounts")).toMatch(
    /^tmpfs \/hirz\/secrets tmpfs ro/,
  );
  // The token that the agent signs in with is not for the program.
  await expect(inside("files", "ls", "/hirz/identity")).rejects.toThrow("No such file");
  await nowhereInTheCluster();
}, 120_000);

test("a change reaches the files of a running pod", async () => {
  await it.set({ HOST: "new.example" });
  await until(async () => (await inside("files", "cat", "/hirz/secrets/db.conf")).includes("@new.example/"), 10);
  await it.set({ HOST: "db.example" });
}, 30_000);

test("a pod that asks for something wrong does not start, and one without the label is left alone", async () => {
  await expect(pod("wrong", {}, wishes({ machine: "x" }))).rejects.toThrow("Hirz: hirz.dev/machine");
  await expect(pod("wrong", {}, wishes({ containers: "other" }))).rejects.toThrow("no container other");
  await pod("plain", {}, { annotations: wishes().annotations });
  expect((await it.json("pod", "plain")).spec.initContainers).toBeUndefined();
  await pod("stranger", { serviceAccountName: "default" }, wishes());
  const start = await until(async () => {
    const { status } = await it.json("pod", "stranger");
    return status.initContainerStatuses?.find((one: any) => one.restartCount > 0 || one.state.terminated);
  }, 40);
  expect(start.name).toBe("hirz-start");
}, 60_000);

test("a job ends although an agent runs beside it", async () => {
  const { labels, annotations } = wishes();
  await it.cluster.apply({
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: { name: "once" },
    spec: {
      template: {
        metadata: { labels, annotations },
        spec: {
          serviceAccountName: "app",
          restartPolicy: "Never",
          containers: [
            { name: "main", image: it.image, command: ["sh", "-c", ". /hirz/secrets/secrets.env; echo $HOST"] },
          ],
        },
      },
    },
  });
  await it.cluster.kubectl("wait", "--for=condition=Complete", "job/once", "--timeout=60s");
  expect(await it.cluster.kubectl("logs", "job/once", "-c", "main")).toBe("db.example");
}, 70_000);

test("the storage driver writes the same values into the memory of a pod", async () => {
  const objects = `- { file: password, secret: PASSWORD }\n- { file: db.conf, template: "{{ HOST }} {{ PASSWORD }}" }\n`;
  const classOf = (name: string, more: object) =>
    it.cluster.apply({
      apiVersion: "secrets-store.csi.x-k8s.io/v1",
      kind: "SecretProviderClass",
      metadata: { name },
      spec: {
        provider: "hirz",
        parameters: { machine: it.machine.id, project: it.project.slug, environment: "dev", ...more },
      },
    });
  await classOf("shop", { objects });
  await classOf("gone", { objects: "- { file: a, secret: GONE }" });
  const volume = (secretProviderClass: string) => ({
    volumes: [
      {
        name: "s",
        csi: { driver: "secrets-store.csi.k8s.io", readOnly: true, volumeAttributes: { secretProviderClass } },
      },
    ],
    containers: [
      { name: "main", image: it.image, command: ["sleep", "100000"], volumeMounts: [{ name: "s", mountPath: "/s" }] },
    ],
  });
  await pod("stored", volume("shop"));
  await pod("without", volume("gone"));
  await ready("stored");
  expect(await inside("stored", "cat", "/s/password")).toBe(value);
  expect(await inside("stored", "cat", "/s/db.conf")).toBe(`db.example ${value}`);
  expect(await inside("stored", "sh", "-c", "grep ' /s ' /proc/mounts")).toMatch(/^tmpfs \/s tmpfs/);
  await until(async () => (await it.cluster.kubectl("get", "events")).includes("There is no secret GONE"), 30);
  await nowhereInTheCluster();
}, 120_000);

test("the pod and the class in the guide, as they stand there", async () => {
  const texts = samples("docs/kubernetes.md", "yaml")
    .filter((text) => /kind: (Pod|SecretProviderClass)/.test(text))
    .map((text) =>
      text
        .replace("0198c6a2-0000-7000-8000-000000000000", it.machine.id)
        .replace("prod", "dev")
        .replace(/name: shop\b/, "name: guide"),
    );
  expect(texts).toHaveLength(2);
  const [wanted, stored] = texts.map((text) => Bun.YAML.parse(text) as any);
  await pod("guide", {}, wanted.metadata);
  await it.cluster.apply(stored);
  await pod("guide-stored", {
    volumes: [
      {
        name: "s",
        csi: {
          driver: "secrets-store.csi.k8s.io",
          readOnly: true,
          volumeAttributes: { secretProviderClass: stored.metadata.name },
        },
      },
    ],
    containers: [
      { name: "main", image: it.image, command: ["sleep", "100000"], volumeMounts: [{ name: "s", mountPath: "/s" }] },
    ],
  });
  await Promise.all([ready("guide"), ready("guide-stored")]);
  expect(await inside("guide", "cat", "/hirz/secrets/database.conf")).toBe(`password = ${JSON.stringify(value)}`);
  expect(await inside("guide-stored", "cat", "/s/password")).toBe(value);
}, 90_000);
