import type { ConnectionSettings } from "@hirz/contracts";
import { type Fetch, orNone, ProviderError, part, renewing, rest, slashless } from "../http";
import { allAtOnce, named, syncing } from "../sync";

export function vaultConnection(settings: ConnectionSettings<"hashicorp-vault">, send: Fetch) {
  const { url, token, roleId, secretId, namespace } = settings;
  const base = `${slashless(url)}/v1`;
  const spot: Record<string, string> = namespace ? { "x-vault-namespace": namespace } : {};
  const signIn = renewing(async () => {
    if (token) return { token, until: Number.POSITIVE_INFINITY };
    if (!roleId || !secretId)
      throw new ProviderError("Vault", 401, "incomplete", "Vault needs a token, or a role id and a secret id.");
    const open = rest("Vault", base, spot, send);
    const { auth } = await open("POST", "/auth/approle/login", { role_id: roleId, secret_id: secretId });
    return { token: auth.client_token as string, until: Date.now() + auth.lease_duration * 1000 };
  });
  const api = rest("Vault", base, async () => ({ ...spot, "x-vault-token": (await signIn()).token }), send);
  return {
    api,
    check: async () => (await api("GET", "/auth/token/lookup-self")).data.display_name as string,
  };
}
export type Vault = ReturnType<typeof vaultConnection>;
const inPath = (path: string) => path.split("/").filter(Boolean).map(part).join("/");

export const vaultSync = syncing<Vault, "hashicorp-vault">("hashicorp-vault", {
  place({ api }, { mount, path }) {
    const at = `/${inPath(mount)}/data/${inPath(path)}`;
    let version = 0;
    return allAtOnce(
      async () => {
        type Answer = { data: { data: Record<string, unknown> | null; metadata: { version: number } } };
        // The newest version may be deleted. Vault says 404 then, and still counts on.
        const found = await orNone(api<Answer>("GET", at));
        const details = found
          ? found.data.metadata.version
          : ((await orNone(api("GET", at.replace("/data/", "/metadata/"))))?.data.current_version ?? 0);
        version = details;
        return Object.entries(found?.data.data ?? {}).map(([key, value]) => ({
          key,
          value: typeof value === "string" ? value : JSON.stringify(value),
        }));
      },
      // Refused when somebody wrote in between.
      (next) => api("POST", at, { options: { cas: version }, data: Object.fromEntries(next) }),
    );
  },
  choices: {
    async mount({ api }) {
      const { data } = await api("GET", "/sys/internal/ui/mounts");
      type Mount = { type: string; options?: { version?: string } };
      return named(
        Object.entries<Mount>(data.secret ?? {})
          .filter(([, mount]) => mount.type === "kv" && mount.options?.version === "2")
          .map(([name]) => name.replace(/\/$/, "")),
      );
    },
  },
});
