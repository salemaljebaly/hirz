import { ApiError, contract } from "@hirz/contracts";
import { follow } from "@hirz/machine";
import { type Access, accesses, agentName, Mistake } from "./hirz";
import { type Change, type Item, type Kubernetes, KubernetesError, paths } from "./kubernetes";
import { endLeases, lease } from "./leases";
import { from, fromKind, isMadeFor, pull, push } from "./objects";
import { kinds, LeaseSpec, PullSpec, type PushSpec } from "./schema";

type Plural = keyof typeof kinds;
type Known = {
  plural: Plural;
  object: Item;
  due: number;
  failures: number;
  running?: Promise<void> | undefined;
  leases?: string[];
  follows?: string;
  seen?: string;
};
export type ControllerOptions = {
  server: string;
  otherServers: string[];
  /** Without any the whole cluster is looked after. */
  namespaces: string[];
  /** How often everything is compared, also when nothing said that it changed. */
  every: number;
  log: (text: string) => void;
};

/** Keeps every object of ours as it was asked for, until the signal ends it. */
export async function controller(cluster: Kubernetes, options: ControllerOptions, signal: AbortSignal) {
  const { log } = options;
  const known = new Map<string, Known>();
  const following = new Map<string, AbortController>();
  const watching = new Map<string, AbortController>();
  const accessFor = accesses(cluster, options.server, options.otherServers);
  let wake = () => {};
  const soon = (key: string) => {
    const one = known.get(key);
    if (!one) return;
    one.due = 0;
    wake();
  };
  const keyOf = (plural: string, { metadata }: Item) => `${plural}/${metadata.namespace}/${metadata.name}`;
  const problem = (error: unknown) => log(error instanceof Error ? error.message : String(error));

  const listen = (one: Known, access: Access, project: string) => {
    const key = JSON.stringify([access.key, project]);
    const before = one.follows;
    one.follows = key;
    if (before && before !== key) tidy();
    if (following.has(key)) return;
    const own = new AbortController();
    following.set(key, own);
    const mine = () => {
      for (const [name, { follows }] of known) if (follows === key) soon(name);
    };
    void follow({
      open: async (last, ending) => {
        const query = { kinds: "secrets.changed" as const, ...(last && { after: last }) };
        return access.call(contract.events.stream, { project, query }, { signal: ending });
      },
      happened: mine,
      connected: mine,
      signal: AbortSignal.any([signal, own.signal]),
    });
  };
  /** Ends what nobody needs any more. */
  const tidy = () => {
    const used = new Set([...known.values()].map(({ follows }) => follows));
    for (const [key, own] of following)
      if (!used.has(key)) {
        own.abort();
        following.delete(key);
      }
    for (const [key, own] of watching)
      if (!known.has(key)) {
        own.abort();
        watching.delete(key);
      }
  };
  /** The Secret of a push is not ours, so only this one is watched. */
  const watchSource = (key: string, namespace: string, name: string) => {
    if (watching.has(key)) return;
    const own = new AbortController();
    watching.set(key, own);
    const ending = AbortSignal.any([signal, own.signal]);
    void cluster.watch(
      paths.secret(namespace),
      { fieldSelector: `metadata.name=${name}` },
      () => soon(key),
      ending,
      problem,
    );
  };

  const status = async (
    key: string,
    { plural, object }: Known,
    ready: boolean,
    reason: string,
    message: string,
    more: object,
  ) => {
    const { name, namespace, generation } = object.metadata;
    const old = object.status?.conditions?.[0];
    const condition = {
      type: "Ready",
      status: ready ? "True" : "False",
      reason,
      message,
      observedGeneration: generation,
      lastTransitionTime:
        old?.status === (ready ? "True" : "False")
          ? old.lastTransitionTime
          : new Date().toISOString().replace(/\.\d+/, ""),
    };
    const next = { conditions: [condition], ...more };
    const now = { ...object.status, ...next };
    if (Bun.deepEquals(now, object.status)) return;
    const path = paths.own(plural, namespace, name);
    const written = await cluster.patch(`${path}/status`, { status: next });
    const one = known.get(key);
    if (one) one.object = { ...one.object, status: written.status };
  };

  const settle = async (key: string, one: Known) => {
    const { object, plural } = one;
    const { namespace = "default" } = object.metadata;
    try {
      const read = kinds[plural].spec.safeParse(object.spec);
      if (!read.success) {
        const [issue] = read.error.issues;
        throw new Mistake(`${issue!.path.join(".") || "spec"}: ${issue!.message}`);
      }
      const spec = read.data;
      const access = await accessFor(namespace, spec);
      if (plural === "hirzpushes") watchSource(key, namespace, spec.secret.name);
      else if (plural === "hirzsecrets") listen(one, access, spec.project);
      const work = {
        hirzsecrets: () => pull(cluster, access, object, spec as PullSpec, log),
        hirzpushes: () => push(cluster, access, object, spec as PushSpec),
        hirzleases: () => lease(cluster, access, object, spec as LeaseSpec, log),
      };
      const { message, more, version, again, leases } = await work[plural]();
      if (leases) one.leases = leases;
      if (again !== undefined) one.due = Math.min(one.due, Date.now() + again);
      // Somebody else changed the Secret after this wrote it.
      if (one.seen && version && one.seen !== version && Number(one.seen) > Number(version)) one.due = 0;
      one.failures = 0;
      await status(key, one, true, "InStep", message, more);
    } catch (error) {
      // Somebody else changed the same object in this moment. It is looked at again at once.
      if (error instanceof KubernetesError && error.status === 409) {
        one.due = Math.min(one.due, Date.now() + 500);
        return;
      }
      one.failures++;
      const wait = Math.min(300, 5 * 2 ** Math.min(one.failures - 1, 6)) * (0.8 + Math.random() * 0.4);
      one.due = Math.min(one.due, Date.now() + wait * 1000);
      const [reason, text] =
        error instanceof Mistake
          ? ["Mistake", error.message]
          : error instanceof ApiError
            ? [error.status === 0 || error.status >= 500 ? "Unreachable" : "Refused", error.message]
            : error instanceof KubernetesError
              ? ["Kubernetes", error.message]
              : ["Failed", "Something went wrong. The log of the operator says more."];
      if (one.failures === 1 || reason === "Failed") log(`${key}: ${(error as Error).message}`);
      await status(key, one, false, reason!, text!, {}).catch(problem);
    }
  };

  const seen = (plural: Plural) => (change: Change) => {
    const key = keyOf(plural, change.object);
    const one = known.get(key);
    if (change.type === "DELETED") {
      known.delete(key);
      tidy();
      // What is being done for it now may still make something, so that comes first.
      const over = (one?.running ?? Promise.resolve()).then(() =>
        // One with the same name goes on with the Secret and the credential in it.
        plural === "hirzpushes" || known.has(key) ? undefined : removed(plural, change.object, one?.leases),
      );
      void over.catch(problem);
      return;
    }
    if (!one) {
      known.set(key, { plural, object: change.object, due: 0, failures: 0 });
      wake();
      return;
    }
    const other = one.object.metadata.generation !== change.object.metadata.generation;
    one.object = change.object;
    if (other) {
      watching.get(key)?.abort();
      watching.delete(key);
      soon(key);
    }
  };
  /** The Secret goes with its object when that was asked for, but never when the whole operator is taken away. */
  const removed = async (plural: "hirzsecrets" | "hirzleases", object: Item, leases?: string[]) => {
    const read = (plural === "hirzleases" ? LeaseSpec : PullSpec).safeParse(object.spec);
    if (!read.success || ("whenDeleted" in read.data && read.data.whenDeleted !== "delete")) return;
    const definition = await cluster.get(`/apis/apiextensions.k8s.io/v1/customresourcedefinitions/${plural}.hirz.dev`);
    if (!definition || (definition.metadata as { deletionTimestamp?: string }).deletionTimestamp) return;
    const { name, namespace = "default" } = object.metadata;
    const path = paths.secret(namespace, read.data.secret.name);
    const secret = await cluster.get(path);
    if (isMadeFor(secret, kinds[plural].kind, name)) {
      await cluster.delete(path);
      log(`Deleted the Secret ${namespace}/${read.data.secret.name} with its object.`);
    }
    if (plural === "hirzleases")
      await endLeases(await accessFor(namespace, read.data), read.data, object, secret, leases);
  };

  const watches: Promise<void>[] = [];
  for (const namespace of options.namespaces.length ? options.namespaces : [undefined]) {
    for (const plural of Object.keys(kinds) as Plural[])
      watches.push(cluster.watch(paths.own(plural, namespace), {}, seen(plural), signal, problem));
    // A Secret of ours that somebody else changed is put right.
    const all = namespace ? paths.secret(namespace) : "/api/v1/secrets";
    const ours = ({ object }: Change) => {
      const { labels = {} } = object.metadata;
      const plural = labels[fromKind] === "HirzLease" ? "hirzleases" : "hirzsecrets";
      const key = `${plural}/${object.metadata.namespace}/${labels[from]}`;
      const one = known.get(key);
      if (!one) return;
      const { resourceVersion } = object.metadata;
      if (one.seen === resourceVersion) return;
      one.seen = resourceVersion!;
      if (!one.running) soon(key);
    };
    watches.push(cluster.watch(all, { labelSelector: from }, ours, signal, problem));
  }
  log(`${agentName} looks after ${options.namespaces.join(", ") || "every namespace"}.`);

  const running = new Set<Promise<void>>();
  while (!signal.aborted) {
    const now = Date.now();
    let next = now + 60_000;
    for (const [key, one] of known) {
      if (one.running) continue;
      if (one.due > now) {
        next = Math.min(next, one.due);
        continue;
      }
      if (running.size >= 8) break;
      one.due = now + options.every * 1000 * (0.9 + Math.random() * 0.2);
      const work = settle(key, one)
        .catch(problem)
        .finally(() => {
          one.running = undefined;
          running.delete(work);
          wake();
        });
      one.running = work;
      running.add(work);
    }
    await new Promise<void>((done) => {
      const timer = setTimeout(done, Math.max(20, next - Date.now()));
      wake = () => {
        clearTimeout(timer);
        done();
      };
      if (signal.aborted) wake();
      signal.addEventListener("abort", wake, { once: true });
    });
  }
  await Promise.allSettled([...running, ...watches]);
}
