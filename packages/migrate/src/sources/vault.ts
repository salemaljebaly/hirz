import type { MigrationSource } from "@hirz/contracts";
import { type Choice, manyAtOnce, orNone, part, type Vault } from "@hirz/providers";
import type { Found } from "../tree";
import { type Loose, layOut } from "./layout";

const joined = (path: string) => path.split("/").filter(Boolean).map(part).join("/");

/** Both versions of the key-value engine. */
export async function keyValueMounts({ api }: Vault): Promise<Choice[]> {
  const { data } = await api<{ data: { secret?: Record<string, { type: string }> } }>("GET", "/sys/internal/ui/mounts");
  return Object.entries(data.secret ?? {})
    .filter(([, { type }]) => type === "kv")
    .map(([name]) => ({ value: name.replace(/\/$/, ""), label: name.replace(/\/$/, "") }));
}

export async function readVault({ api }: Vault, source: MigrationSource<"hashicorp-vault">): Promise<Found> {
  const mount = source.mount.replace(/^\/+|\/+$/g, "");
  type Mount = { type: string; options?: { version?: string } | null };
  const { data } = await api<{ data: Mount }>("GET", `/sys/internal/ui/mounts/${joined(mount)}`);
  // The first version of this engine has neither versions nor details.
  const second = data.options?.version === "2";
  const at = (kind: string, path: string) => `/${joined(mount)}${second ? `/${kind}` : ""}/${joined(path)}`;

  const paths: string[] = [];
  const walk = async (folder: string): Promise<void> => {
    const answer = await orNone(
      api<{ data: { keys: string[] } }>("GET", `${at("metadata", folder)}${folder ? "/" : ""}?list=true`),
    );
    const keys = answer?.data.keys ?? [];
    for (const key of keys) if (!key.endsWith("/")) paths.push(`${folder}/${key}`.replace(/^\//, ""));
    await manyAtOnce(
      keys.filter((key) => key.endsWith("/")),
      4,
      (key) => walk(`${folder}/${key.slice(0, -1)}`.replace(/^\//, "")),
    );
  };
  await walk(source.path.replace(/^\/+|\/+$/g, ""));

  const loose: Loose[] = [];
  const gone: string[] = [];
  let versions = 0;
  await manyAtOnce(paths.sort(), 8, async (path) => {
    type Details = { custom_metadata?: Record<string, string> | null; version: number };
    type Answer = { data: { data: Record<string, unknown> | null; metadata: Details } };
    const answer = await orNone(api<Answer | { data: Record<string, unknown> }>("GET", at("data", path)));
    const content = second ? (answer as Answer | undefined)?.data.data : answer?.data;
    if (!content) return void gone.push(path);
    const details = second ? (answer as Answer).data.metadata : undefined;
    if ((details?.version ?? 1) > 1) versions += 1;
    loose.push({ path, content: content as Record<string, unknown>, metadata: details?.custom_metadata ?? undefined });
  });
  loose.sort((a, b) => (a.path < b.path ? -1 : 1));
  const found = layOut(mount, loose, source);
  for (const name of gone) found.leftovers.push({ kind: "deleted-secret", name });
  if (versions) found.leftovers.push({ kind: "version-history", name: mount, count: versions });
  return found;
}
