import { sha256 } from "@hirz/crypto";
import type { Item, Kubernetes } from "./kubernetes";
import { paths } from "./kubernetes";

export const marks = {
  /** On a Secret: how often each key has changed. It says nothing about the values. */
  changes: "hirz.dev/changes",
  changedAt: "hirz.dev/changed-at",
  /** On a workload: the state of the Secrets that its pods were started with. */
  seen: "hirz.dev/seen",
  restart: "hirz.dev/restart",
  restartedAt: "hirz.dev/restarted-at",
} as const;
const kinds = ["deployments", "statefulsets", "daemonsets"];

type Container = {
  env?: { valueFrom?: { secretKeyRef?: { name: string; key: string } } }[];
  envFrom?: { secretRef?: { name: string } }[];
};
type Volume = {
  secret?: { secretName: string };
  projected?: { sources: { secret?: { name: string } }[] };
};
type PodSpec = { containers: Container[]; initContainers?: Container[]; volumes?: Volume[] };

/**
 * What a pod takes from a Secret at its start: the names of the keys, or
 * "all". A volume is brought up to date by the cluster itself, so it only
 * counts when the program asks for it.
 */
export function takenFrom(spec: PodSpec, secret: string, volumes: boolean): string[] | "all" | undefined {
  const keys = new Set<string>();
  for (const { env, envFrom } of [...spec.containers, ...(spec.initContainers ?? [])]) {
    if (envFrom?.some((from) => from.secretRef?.name === secret)) return "all";
    for (const { valueFrom } of env ?? [])
      if (valueFrom?.secretKeyRef?.name === secret) keys.add(valueFrom.secretKeyRef.key);
  }
  const mounted = spec.volumes?.some(
    (v) => v.secret?.secretName === secret || v.projected?.sources.some((s) => s.secret?.name === secret),
  );
  if (mounted && volumes) return "all";
  return keys.size ? [...keys].sort() : undefined;
}

const parsed = (text: string | undefined): Record<string, string> => {
  try {
    return JSON.parse(text ?? "{}");
  } catch {
    return {};
  }
};
/** Counts a change for each key whose value is another one than before, and for those that came or went. */
export function countChanges(old: Item | undefined, data: Record<string, string>): Record<string, number> {
  const before = parsed(old?.metadata.annotations?.[marks.changes]) as unknown as Record<string, number>;
  const next: Record<string, number> = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(old?.data ?? {}), ...Object.keys(data)])) {
    const same = old?.data?.[key] === data[key];
    next[key] = (before[key] ?? (same ? 1 : 0)) + (same ? 0 : 1);
  }
  return next;
}

/**
 * Starts the workloads again that took something from the Secret which is not
 * the same any more. Each workload remembers what its pods were started with,
 * so nothing is missed when this program ends half way.
 */
export async function restartUsers(
  cluster: Kubernetes,
  secret: Item,
  restart: "auto" | "all" | "never",
  log: (text: string) => void,
) {
  const { name, namespace } = secret.metadata;
  const changes = parsed(secret.metadata.annotations?.[marks.changes]) as unknown as Record<string, number>;
  const changedAt = Date.parse(secret.metadata.annotations?.[marks.changedAt] ?? "") || 0;
  for (const kind of kinds)
    for (const workload of await cluster.list(paths.workloads(namespace!, kind))) {
      const { metadata, spec } = workload;
      const own = metadata.annotations?.[marks.restart];
      const taken = takenFrom(spec.template.spec, name, restart === "all" || own === "all");
      if (!taken) continue;
      const keys = taken === "all" ? Object.keys(changes).sort() : taken;
      const state = sha256(JSON.stringify(keys.map((key) => [key, changes[key] ?? 0]))).slice(0, 16);
      const seen = parsed(metadata.annotations?.[marks.seen]);
      if (seen[name] === state) continue;
      // Nobody has looked at this workload yet. Its pods are old only when it was there before a change of what it takes.
      const again = keys.some((key) => changes[key]! > 1);
      const late = !seen[name] && !(again && Date.parse(metadata.creationTimestamp!) < changedAt);
      const quiet = late || restart === "never" || own === "never";
      await cluster.patch(paths.workloads(namespace!, kind, metadata.name), {
        metadata: {
          resourceVersion: metadata.resourceVersion,
          annotations: { [marks.seen]: JSON.stringify({ ...seen, [name]: state }) },
        },
        ...(!quiet && {
          spec: { template: { metadata: { annotations: { [marks.restartedAt]: new Date().toISOString() } } } },
        }),
      });
      if (!quiet) log(`Started ${kind.slice(0, -1)} ${namespace}/${metadata.name} again: ${name} changed.`);
    }
}
