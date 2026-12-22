import type { MigrationSource } from "@hirz/contracts";
import { type Doppler, manyAtOnce, orNone, part } from "@hirz/providers";
import { empty, type Found } from "../tree";

type Config = { name: string; environment: string; root: boolean; inherits?: { project: string; config: string }[] };
type Secret = { raw: string | null; computed: string | null; note?: string | null };
/** Doppler adds these to every config by itself. */
const itsOwn = /^DOPPLER_(PROJECT|ENVIRONMENT|CONFIG)$/;

/** A root config becomes an environment. A branch becomes one too, which imports its root and holds only what differs. */
export async function readDoppler(service: Doppler, { project }: MigrationSource<"doppler">): Promise<Found> {
  const { api, everyPage } = service;
  const its = `project=${part(project)}`;
  const { project: about } = await api<{ project: { name: string; description?: string } }>(
    "GET",
    `/v3/projects/project?${its}`,
  );
  const found = empty(about.name, about.description ?? "");
  const [environments, configs] = await Promise.all([
    everyPage<{ id: string; name: string }>(`/v3/environments?${its}`, "environments"),
    everyPage<Config>(`/v3/configs?${its}`, "configs"),
  ]);
  const roots = new Map(configs.filter(({ root }) => root).map((one) => [one.environment, one.name]));
  const values = new Map<string, Record<string, Secret>>();
  await manyAtOnce(configs, 4, async ({ name }) => {
    const { secrets } = await api<{ secrets: Record<string, Secret> }>(
      "GET",
      `/v3/configs/config/secrets?${its}&config=${part(name)}&include_dynamic_secrets=false`,
    );
    values.set(name, secrets);
  });
  for (const config of configs) {
    const environment = config.name;
    const root = config.root ? undefined : roots.get(config.environment);
    const title = environments.find(({ id }) => id === config.environment)?.name ?? config.environment;
    found.environments.push({ slug: environment, name: config.root ? title : `${title}: ${config.name}` });
    if (root) found.imports.push({ environment, path: "/", from: [{ environment: root, path: "/" }] });
    for (const { project, config: name } of config.inherits ?? [])
      found.leftovers.push({ kind: "import", name: `${project}.${name}`, where: environment });
    for (const [name, secret] of Object.entries(values.get(config.name)!)) {
      if (itsOwn.test(name)) continue;
      if (secret.raw === null || secret.raw === undefined) {
        found.leftovers.push({ kind: "hidden-value", name: `${environment}:/${name}` });
        continue;
      }
      const above = root && values.get(root)?.[name];
      if (above && above.raw === secret.raw && above.computed === secret.computed) continue;
      found.secrets.push({
        environment,
        path: "/",
        name,
        value: secret.raw,
        reads: secret.computed ?? undefined,
        comment: secret.note ?? undefined,
      });
    }
    const [tokens, syncs] = await Promise.all([
      orNone(
        api<{ tokens: { name: string }[] }>("GET", `/v3/configs/config/tokens?${its}&config=${part(config.name)}`),
      ),
      orNone(
        api<{ syncs: { integration: string }[] }>("GET", `/v3/configs/config/syncs?${its}&config=${part(config.name)}`),
      ),
    ]);
    for (const { name } of tokens?.tokens ?? []) found.leftovers.push({ kind: "machine", name, where: environment });
    for (const { integration } of syncs?.syncs ?? [])
      found.leftovers.push({ kind: "sync", name: integration, where: environment });
  }
  const [webhooks, members] = await Promise.all([
    orNone(api<{ webhooks: { url: string }[] }>("GET", `/v3/webhooks?${its}`)),
    orNone(everyPage<{ type: string; slug: string }>(`/v3/projects/project/members?${its}`, "members")),
  ]);
  for (const { url } of webhooks?.webhooks ?? [])
    found.leftovers.push({ kind: "webhook", name: URL.canParse(url) ? new URL(url).host : url });
  for (const { type, slug } of members ?? [])
    found.leftovers.push({
      kind: type === "group" ? "group" : type === "service_account" ? "machine" : "member",
      name: slug,
    });

  const configNames = new Set(configs.map(({ name }) => name));
  found.reference = (text, from) => {
    const parts = text.split(".");
    const name = parts.pop()!;
    if (parts.length === 2 && parts[0] === project) parts.shift();
    if (parts.length > 1) return undefined;
    const [environment = from.environment] = parts;
    if (!configNames.has(environment)) return undefined;
    const own = found.secrets.some((one) => one.environment === environment && one.name === name);
    if (own) return { environment, path: "/", name };
    // Inherited from the root, which this environment imports.
    const config = configs.find((one) => one.name === environment);
    const root = config && !config.root && roots.get(config.environment);
    return root && values.get(root)?.[name] ? { environment: root, path: "/", name } : undefined;
  };
  return found;
}
