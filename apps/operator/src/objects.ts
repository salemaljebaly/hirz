import { ApiError, contract } from "@hirz/contracts";
import { template } from "@hirz/formats";
import { type Access, Mistake, readValues } from "./hirz";
import type { Item, Kubernetes } from "./kubernetes";
import { paths } from "./kubernetes";
import type { Made, PullSpec, PushSpec } from "./schema";
import { countChanges, marks, restartUsers } from "./workloads";

/** On a Secret: the object that it is made for, and its kind when that is not HirzSecret. */
export const from = "hirz.dev/from";
export const fromKind = "hirz.dev/from-kind";
const makerOf = ({ metadata: { labels } }: Item) =>
  labels?.[from] && `${labels[fromKind] ?? "HirzSecret"}/${labels[from]}`;
/** Whether this Secret belongs to that object. */
export const isMadeFor = (secret: Item | undefined, kind: string, name: string) =>
  !!secret && makerOf(secret) === `${kind}/${name}`;
const encoded = (value: string | Buffer) => Buffer.from(value as string).toString("base64");
/** What the Secret will hold: every value under its own name, or what the templates say. */
export function dataOf({ secret }: Pick<Made, "secret">, values: Record<string, string>, files = new Set<string>()) {
  const wanted: [string, string | Buffer][] = [];
  if (secret.template)
    for (const [key, source] of Object.entries(secret.template))
      try {
        wanted.push([key, template(source)(values)]);
      } catch (error) {
        throw new Mistake(`The template of ${key}: ${(error as Error).message}`);
      }
  else
    for (const [name, value] of Object.entries(values))
      wanted.push([name, files.has(name) ? Buffer.from(value, "base64") : value]);
  const wrong = wanted.find(([key]) => !/^[-._a-zA-Z0-9]{1,253}$/.test(key));
  if (wrong) throw new Mistake(`Kubernetes does not take ${wrong[0]} as a key. Give it another one with a template.`);
  const data = Object.fromEntries(
    wanted.sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, value]) => [key, encoded(value)]),
  );
  const size = wanted.reduce((sum, [key, value]) => sum + key.length + Buffer.byteLength(value), 0);
  if (size > 1024 * 1024) throw new Mistake("These are more than the 1 MiB that a Secret can hold.");
  return data;
}
const holds = (all: Record<string, string> = {}, some: Record<string, string>) =>
  Object.entries(some).every(([name, value]) => all[name] === value);
const sameData = (a: Record<string, string> = {}, b: Record<string, string>) =>
  Object.keys(a).length === Object.keys(b).length && holds(a, b);

/** The Secret as it is now. It is refused when it belongs to somebody else. */
export async function current(cluster: Kubernetes, kind: string, { metadata }: Item, { secret }: Made) {
  const old = await cluster.get(paths.secret(metadata.namespace!, secret.name));
  const maker = old && makerOf(old);
  if (old && maker !== `${kind}/${metadata.name}` && (maker || !secret.adopt))
    throw new Mistake(
      maker
        ? `The Secret ${secret.name} belongs to ${old.metadata.labels![from]}.`
        : `There is a Secret ${secret.name} that somebody else made. Set adopt to take it over.`,
    );
  if (old?.type && old.type !== secret.type)
    throw new Mistake(`The Secret ${secret.name} is of the type ${old.type}. Kubernetes never changes a type.`);
  return old;
}
/** Writes the Secret when it is not as it should be, and starts those again that use what changed. */
export async function keep(
  cluster: Kubernetes,
  kind: string,
  { metadata: { name, namespace } }: Item,
  { secret, restart }: Made,
  old: Item | undefined,
  data: Record<string, string>,
  more: Record<string, string>,
  log: (text: string) => void,
) {
  const labels = {
    ...secret.labels,
    "app.kubernetes.io/managed-by": "hirz",
    [from]: name,
    ...(kind !== "HirzSecret" && { [fromKind]: kind }),
  };
  const annotations = { ...secret.annotations, ...more };
  let made = old;
  const changed = !old || !sameData(old.data, data);
  if (changed || !holds(old.metadata.labels, labels) || !holds(old.metadata.annotations, annotations)) {
    const next = {
      apiVersion: "v1",
      kind: "Secret",
      type: secret.type,
      metadata: {
        name: secret.name,
        namespace,
        ...(old && { resourceVersion: old.metadata.resourceVersion }),
        labels: { ...old?.metadata.labels, ...labels },
        annotations: {
          ...old?.metadata.annotations,
          ...annotations,
          ...(changed && {
            [marks.changes]: JSON.stringify(countChanges(old, data)),
            [marks.changedAt]: new Date().toISOString(),
          }),
        },
      },
      data,
    };
    made = old
      ? await cluster.replace(paths.secret(namespace!, secret.name), next)
      : await cluster.create(paths.secret(namespace!), next);
    if (changed) log(`${old ? "Changed" : "Made"} the Secret ${namespace}/${secret.name}.`);
  }
  await restartUsers(cluster, made!, restart, log);
  return made!;
}

export async function pull(
  cluster: Kubernetes,
  access: Access,
  object: Item,
  spec: PullSpec,
  log: (text: string) => void,
): Promise<Outcome> {
  const { values, files } = await readValues(access.call, spec, true);
  const data = dataOf(spec, values, files);
  const old = await current(cluster, "HirzSecret", object, spec);
  const made = await keep(cluster, "HirzSecret", object, spec, old, data, {}, log);
  return { message: `${Object.keys(data).length} keys`, more: {}, version: made.metadata.resourceVersion };
}

/** What the status of a push keeps: only names and numbers. */
type Pushed = { pushed?: string[]; asked?: { request: string; version: string } | null };
export type Outcome = {
  message: string;
  more: object;
  version?: string | undefined;
  /** Look again after this many milliseconds, when that is sooner than usual. */
  again?: number;
  /** The credentials that live because of this object. */
  leases?: string[];
};
export async function push(cluster: Kubernetes, access: Access, object: Item, spec: PushSpec): Promise<Outcome> {
  const { name, namespace = "default" } = object.metadata;
  const secret = await cluster.get(paths.secret(namespace, spec.secret.name));
  if (!secret) throw new Mistake(`There is no Secret ${spec.secret.name}.`);
  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(secret.data ?? {})) {
    if (spec.secret.keys && !spec.secret.keys.includes(key)) continue;
    try {
      values[key] = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.from(value, "base64"));
    } catch {
      throw new Mistake(`${key} is not text, so it cannot be sent.`);
    }
  }
  const { project, environment, path } = spec;
  // The first push makes the folder.
  const { values: there } = await readValues(access.call, spec, false).catch((error) => {
    if (error instanceof ApiError && error.code === "not_found") return { values: {} as Record<string, string> };
    throw error;
  });
  const status = (object.status ?? {}) as Pushed;
  const changed = Object.keys(values).filter((key) => there[key] !== values[key]);
  const gone = spec.deletes ? (status.pushed ?? []).filter((key) => !(key in values) && key in there) : [];
  const version = secret.metadata.resourceVersion!;
  const message = `${Object.keys(values).length} keys`;
  const pushed = Object.keys(values).sort();
  if (!changed.length && !gone.length) return { message, more: { pushed, asked: null } };
  // One question is enough. It is asked again when the Secret is another one.
  if (status.asked?.version === version) return { message: "Waits for an approval", more: {} };
  const about = { environment, path, message: `From Kubernetes: ${namespace}/${name}` };
  let request: string | null = null;
  if (changed.length)
    request = (
      await access.call(contract.secrets.write, {
        project,
        body: { ...about, secrets: changed.map((key) => ({ name: key, value: values[key]! })) },
      })
    ).request;
  if (gone.length)
    request =
      (await access.call(contract.secrets.delete, { project, body: { ...about, names: gone } })).request ?? request;
  // What is only asked for is still what came from here before.
  if (request) return { message: "Waits for an approval", more: { asked: { request, version } } };
  return { message, more: { pushed, asked: null } };
}
