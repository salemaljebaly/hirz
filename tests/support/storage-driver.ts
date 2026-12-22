import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import { parseAllDocuments } from "yaml";

const version = "1.6.2";
const registrar = "1.3.0";
const module = "sigs.k8s.io/secrets-store-csi-driver";
/** The real Secrets Store CSI driver, built from its sources, and what a cluster needs to run it. */
export async function storageDriver() {
  const cache = join(tmpdir(), `hirz-storage-driver-${version}`);
  if (!existsSync(join(cache, "bin/csi-node-driver-registrar"))) {
    const env = { ...process.env, GOPATH: cache, CGO_ENABLED: "0", GOFLAGS: "-buildvcs=false -modcacherw" };
    await $`go install ${module}/cmd/secrets-store-csi-driver@v${version}`.env(env).cwd(tmpdir()).quiet();
    const second = "github.com/kubernetes-csi/node-driver-registrar/cmd/csi-node-driver-registrar";
    await $`go install ${second}@v${registrar}`.env(env).cwd(tmpdir()).quiet();
  }
  const folder = join(cache, `pkg/mod/${module}@v${version}/deploy`);
  const files = [
    "secrets-store.csi.x-k8s.io_secretproviderclasses.yaml",
    "secrets-store.csi.x-k8s.io_secretproviderclasspodstatuses.yaml",
    "rbac-secretproviderclass.yaml",
    "csidriver.yaml",
    "secrets-store-csi-driver.yaml",
  ];
  const items = files.flatMap((file) =>
    parseAllDocuments(readFileSync(join(folder, file), "utf8")).map((document) => document.toJS() as any),
  );
  for (const item of items.filter(Boolean)) {
    // What the provider needs from whoever installs the driver: the token of the pod.
    if (item.kind === "CSIDriver") item.spec.tokenRequests = [{ audience: "" }];
    if (item.kind !== "DaemonSet") continue;
    const { spec } = item.spec.template;
    // Our own images cannot come from the registry, so the programs come from the node.
    spec.volumes.push({ name: "programs", hostPath: { path: "/driver" } });
    spec.containers = spec.containers.filter((one: any) => one.name !== "liveness-probe");
    for (const container of spec.containers) {
      const program = container.name === "secrets-store" ? "secrets-store-csi-driver" : "csi-node-driver-registrar";
      Object.assign(container, { image: "hirz/cli:test", command: [`/driver/${program}`] });
      container.securityContext = { ...container.securityContext, runAsUser: 0 };
      container.volumeMounts.push({ name: "programs", mountPath: "/driver" });
      delete container.livenessProbe;
      delete container.resources;
    }
  }
  return {
    args: ["-v", `${join(cache, "bin")}:/driver:ro`],
    manifest: { apiVersion: "v1", kind: "List", items: items.filter(Boolean) },
  };
}
