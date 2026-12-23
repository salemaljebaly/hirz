import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { $ } from "bun";
import { program } from "./programs";
import { scratch } from "./scratch";

/** The settings are for a node that runs inside a container of a machine with the first kind of control groups. */
const settings = `kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
containerdConfigPatches:
  - |
    [plugins.'io.containerd.cri.v1.runtime']
      restrict_oom_score_adj = true
    [plugins.'io.containerd.cri.v1.runtime'.containerd.runtimes.runc.options]
      SystemdCgroup = false
nodes:
  - role: control-plane
    kubeadmConfigPatches:
      - |
        kind: KubeletConfiguration
        failCgroupV1: false
        cgroupDriver: cgroupfs
        cgroupsPerQOS: false
        enforceNodeAllocatable: [none]
`;

/** A cluster the way kubeadm makes it: with systemd, and with an API server that reads its own manifest. */
export async function kindCluster() {
  const kind = join(await program("kind"), "kind");
  const folder = scratch("hirz-kind");
  const name = `hirz-test-${process.pid}`;
  const [config, access] = [join(folder, "kind.yaml"), join(folder, "kubeconfig")];
  writeFileSync(config, settings);
  const stop = () => $`${kind} delete cluster --name ${name} --kubeconfig ${access}`.quiet().nothrow().text();
  try {
    await $`${kind} create cluster --name ${name} --config ${config} --kubeconfig ${access} --wait 90s`.quiet();
  } catch (error) {
    await stop();
    throw error;
  }
  const node = `${name}-control-plane`;
  const sh = async (script: string, input = "") => {
    const done = await $`docker exec -i ${node} sh -c ${script} < ${new Response(input)}`.quiet().nothrow();
    if (done.exitCode) throw new Error(`${script.slice(0, 200)} ended with ${done.exitCode}: ${done.stderr}`);
    return done.stdout.toString();
  };
  const gateway = await $`docker network inspect kind -f ${"{{range .IPAM.Config}}{{.Gateway}} {{end}}"}`
    .quiet()
    .text();
  return {
    node,
    sh,
    stop,
    kubectl: (args: string, input = "") => sh(`kubectl --kubeconfig /etc/kubernetes/admin.conf ${args}`, input),
    /** Where a program in the cluster reaches what listens on this machine. */
    outside: gateway.split(" ").find((address) => address.includes("."))!,
  };
}
