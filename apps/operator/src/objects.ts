import { contract } from "@hirz/contracts";
import { template } from "@hirz/formats";
import { type Access, Mistake, readValues } from "./hirz";
import type { Item, Kubernetes } from "./kubernetes";
import { paths } from "./kubernetes";
import type { PullSpec, PushSpec } from "./schema";
import { countChanges, marks, restartUsers } from "./workloads";

export const from = "hirz.dev/from";
const encoded = (text: string) => Buffer.from(text).toString("base64");
/** What the Secret will hold: every value under its own name, or what the templates say. */
export function dataOf({ secret }: PullSpec, values: Record<string, string>) {
  const wanted: [string, string][] = [];
  if (secret.template)
    for (const [key, source] of Object.entries(secret.template))
      try {
        wanted.push([key, template(source)(values)]);
      } catch (error) {
        throw new Mistake(`The template of ${key}: ${(error as Error).message}`);
      }
  else wanted.push(...Object.entries(values));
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

export async function pull(
  cluster: Kubernetes,
  access: Access,
  object: Item,
  spec: PullSpec,
  log: (text: string) => void,
) {
  const { name, namespace = "default" } = object.metadata;
  const { secret } = spec;
  const { values } = await readValues(access.call, spec, true);
  const data = dataOf(spec, values);
  const old = await cluster.get(paths.secret(namespace, secret.name));
  const owner = old?.metadata.labels?.[from];
  if (old && owner !== name && (owner || !secret.adopt))
    throw new Mistake(
      owner
        ? `The Secret ${secret.name} belongs to ${owner}.`
        : `There is a Secret ${secret.name} that somebody else made. Set adopt to take it over.`,
    );
  if (old?.type && old.type !== secret.type)
    throw new Mistake(`The Secret ${secret.name} is of the type ${old.type}. Kubernetes never changes a type.`);
  const labels = { ...secret.labels, "app.kubernetes.io/managed-by": "hirz", [from]: name };
  let made = old;
  const changed = !old || !sameData(old.data, data);
  if (changed || !holds(old.metadata.labels, labels) || !holds(old.metadata.annotations, secret.annotations)) {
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
          ...secret.annotations,
          ...(changed && {
            [marks.changes]: JSON.stringify(countChanges(old, data)),
            [marks.changedAt]: new Date().toISOString(),
          }),
        },
      },
      data,
    };
    made = old
      ? await cluster.replace(paths.secret(namespace, secret.name), next)
      : await cluster.create(paths.secret(namespace), next);
    log(`${old ? "Changed" : "Made"} the Secret ${namespace}/${secret.name}.`);
  }
  await restartUsers(cluster, made!, spec.restart, log);
  return { message: `${Object.keys(data).length} keys`, more: {}, version: made!.metadata.resourceVersion };
}

/** What the status of a push keeps: only names and numbers. */
type Pushed = { pushed?: string[]; asked?: { request: string; version: string } | null };
type Outcome = { message: string; more: object; version?: string | undefined };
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
  const { values: there } = await readValues(access.call, spec, false);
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
