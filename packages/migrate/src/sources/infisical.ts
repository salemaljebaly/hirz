import type { Leftover, MigrationSource } from "@hirz/contracts";
import { type Infisical, manyAtOnce, orNone, ProviderError, part } from "@hirz/providers";
import { empty, type Found, folderKey, show } from "../tree";

type Secret = {
  secretKey: string;
  secretValue: string;
  secretValueHidden?: boolean;
  secretPath: string;
  secretComment?: string;
  secretReminderNote?: string | null;
  secretReminderRepeatDays?: number | null;
  secretMetadata?: { key: string; value: string }[] | null;
  tags?: { slug?: string; name?: string }[];
  type: string;
  isRotatedSecret?: boolean;
};
type Import = {
  importPath: string;
  position: number;
  isReplication?: boolean;
  isReserved?: boolean;
  importEnv: { slug: string };
};

/** Lists that an identity may not see, or that an older server does not have, are reported as unread. */
const maybe = <T>(work: Promise<T>): Promise<T | undefined> =>
  work.catch((error) => {
    if (error instanceof ProviderError && !error.mayPass) return undefined;
    throw error;
  });

export async function readInfisical({ api }: Infisical, { project }: MigrationSource<"infisical">): Promise<Found> {
  type Workspace = { name: string; slug: string; description?: string; environments: { slug: string; name: string }[] };
  const { workspace } = await api<{ workspace: Workspace }>("GET", `/v1/workspace/${part(project)}`);
  const found = empty(workspace.name, workspace.description ?? "");
  found.environments = workspace.environments.map(({ slug, name }) => ({ slug, name }));

  const query = (more: Record<string, string>) => new URLSearchParams({ workspaceId: project, ...more });
  await manyAtOnce(found.environments, 2, async ({ slug: environment }) => {
    const all = { environment, recursive: "true" };
    const secretsOf = async (expandSecretReferences: string) =>
      (
        await api<{ secrets: Secret[] }>(
          "GET",
          `/v3/secrets/raw?${query({ ...all, secretPath: "/", viewSecretValue: "true", include_imports: "false", expandSecretReferences })}`,
        )
      ).secrets.filter(({ type }) => type === "shared");
    const [raw, read, { folders }] = await Promise.all([
      secretsOf("false"),
      secretsOf("true"),
      api<{ folders: { relativePath?: string; name: string }[] }>("GET", `/v1/folders?${query({ ...all, path: "/" })}`),
    ]);
    const reads = new Map(read.map((one) => [`${one.secretPath}\n${one.secretKey}`, one.secretValue]));
    for (const one of raw) {
      const at = { environment, path: one.secretPath, name: one.secretKey };
      const where = show(at);
      if (one.secretValueHidden) {
        found.leftovers.push({ kind: "hidden-value", name: where });
        continue;
      }
      if (one.isRotatedSecret) found.leftovers.push({ kind: "rotated-secret", name: where });
      const days = one.secretReminderRepeatDays;
      found.secrets.push({
        ...at,
        value: one.secretValue,
        reads: reads.get(`${at.path}\n${at.name}`),
        comment: one.secretComment,
        tags: one.tags?.map(({ slug, name }) => slug ?? name ?? "").filter(Boolean),
        metadata: Object.fromEntries((one.secretMetadata ?? []).map(({ key, value }) => [key, value])),
        reminder: days
          ? {
              everyDays: Math.min(days, 3650),
              ...(one.secretReminderNote && { note: one.secretReminderNote.slice(0, 300) }),
            }
          : undefined,
      });
    }
    const paths = ["/", ...folders.map(({ relativePath, name }) => relativePath ?? `/${name}`)];
    found.folders.push(...paths.map((path) => ({ environment, path })));
    await manyAtOnce(paths, 4, async (path) => {
      const { secretImports } = await api<{ secretImports: Import[] }>(
        "GET",
        `/v1/secret-imports?${query({ environment, path })}`,
      );
      const list = secretImports.filter(({ isReserved }) => !isReserved).sort((a, b) => a.position - b.position);
      if (list.length)
        found.imports.push({
          environment,
          path,
          from: list.map(({ importEnv, importPath }) => ({ environment: importEnv.slug, path: importPath })),
        });
      for (const one of list.filter(({ isReplication }) => isReplication))
        found.leftovers.push({
          kind: "replication",
          name: `${one.importEnv.slug}:${one.importPath}`,
          where: `${environment}:${path}`,
        });
    });
    const dynamic = await maybe(
      api<{ dynamicSecrets: { name: string }[] }>(
        "GET",
        `/v1/dynamic-secrets?${new URLSearchParams({ projectSlug: workspace.slug, environmentSlug: environment, path: "/" })}`,
      ),
    );
    for (const { name } of dynamic?.dynamicSecrets ?? [])
      found.leftovers.push({ kind: "dynamic-secret", name, where: environment });
  });

  const id = part(project);
  type Named = { name?: string };
  type Look = { kind: Leftover["kind"]; path: string; names: (answer: any) => (string | undefined)[] };
  const looks: Look[] = [
    {
      kind: "member",
      path: `/v1/projects/${id}/memberships`,
      names: ({ memberships }) => memberships.map((one: { user: { username?: string } }) => one.user.username),
    },
    {
      kind: "machine",
      path: `/v1/projects/${id}/identity-memberships?limit=100`,
      names: ({ identityMemberships }) => identityMemberships.map((one: { identity: Named }) => one.identity.name),
    },
    {
      kind: "group",
      path: `/v1/projects/${id}/groups`,
      names: ({ groupMemberships }) => groupMemberships.map((one: { group: Named }) => one.group.name),
    },
    {
      kind: "sync",
      path: `/v1/secret-syncs?projectId=${id}`,
      names: ({ secretSyncs }) => secretSyncs.map(({ name }: Named) => name),
    },
    {
      kind: "sync",
      path: `/v1/projects/${id}/integrations`,
      names: ({ integrations }) => integrations.map((one: { integration: string }) => one.integration),
    },
    {
      kind: "rotation",
      path: `/v2/secret-rotations?projectId=${id}`,
      names: ({ secretRotations }) => secretRotations.map(({ name }: Named) => name),
    },
    {
      kind: "webhook",
      path: `/v1/webhooks?projectId=${id}&workspaceId=${id}`,
      names: ({ webhooks }) =>
        webhooks.map(({ url }: { url: string }) => (URL.canParse(url) ? new URL(url).host : url)),
    },
    {
      kind: "policy",
      path: `/v1/secret-approvals?workspaceId=${id}`,
      names: ({ approvals }) => approvals.map(({ name }: Named) => name),
    },
    {
      kind: "policy",
      path: `/v1/access-approvals/policies?projectSlug=${part(workspace.slug)}`,
      names: ({ approvals }) => approvals.map(({ name }: Named) => name),
    },
  ];
  const unread = new Set<Leftover["kind"]>();
  await manyAtOnce(looks, 4, async ({ kind, path, names }) => {
    const answer = await maybe(orNone(api("GET", path)));
    if (!answer) unread.add(kind);
    else for (const name of names(answer)) found.leftovers.push({ kind, name: name ?? "?" });
  });

  for (const name of unread) found.leftovers.push({ kind: "unread", name });

  const known = new Set(found.secrets.map(({ environment, path, name }) => `${environment}:${path}\n${name}`));
  found.reference = (text, from) => {
    if (!text.includes(".")) return known.has(`${folderKey(from)}\n${text}`) ? { ...from, name: text } : undefined;
    const [environment = "", ...parts] = text.split(".");
    const name = parts.pop() ?? "";
    const path = `/${parts.join("/")}`;
    return known.has(`${environment}:${path}\n${name}`) ? { environment, path, name } : undefined;
  };
  return found;
}
