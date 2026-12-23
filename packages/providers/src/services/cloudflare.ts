import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, part, rest } from "../http";
import { type Choice, named, oneByOne, pages, syncing } from "../sync";

export function cloudflareConnection({ token, account }: ConnectionSettings<"cloudflare">, send: Fetch) {
  const api = rest("Cloudflare", "https://api.cloudflare.com/client/v4", bearer(token), send);
  const base = `/accounts/${part(account)}`;
  return {
    account,
    /** Names do not belong to an account, so their addresses stand apart. */
    zones: api,
    /** Whether another token of the account works. */
    verify: (other: string) =>
      rest("Cloudflare", "https://api.cloudflare.com/client/v4", bearer(other), send)("GET", `${base}/tokens/verify`),
    api: async <T = any>(method: string, path: string, body?: unknown, headers?: Record<string, string>) =>
      (await api<{ result: T }>(method, base + path, body, headers && { headers }))?.result,
    all: <T>(path: string) =>
      pages<T, number>(async (page = 1) => {
        const { result } = await api("GET", `${base}${path}?per_page=100&page=${page}`);
        return { items: result, next: result.length === 100 ? page + 1 : null };
      }),
    async check() {
      await api("GET", `${base}/tokens/verify`).catch(() => api("GET", "/user/tokens/verify"));
      return ((await api("GET", base))?.result?.name as string) ?? account;
    },
  };
}
export type Cloudflare = ReturnType<typeof cloudflareConnection>;
type Secret = { id: string; name: string; modified: string; status: string };

export const cloudflareWorkers = syncing<Cloudflare, "cloudflare-workers">("cloudflare-workers", {
  place({ api }, { script }) {
    const base = `/workers/scripts/${part(script)}`;
    return {
      read: async () => (await api<{ name: string }[]>("GET", `${base}/secrets`)).map(({ name }) => ({ key: name })),
      // Every request makes a new version of the Worker, so there is only one.
      async apply(changes, done) {
        const secrets = changes.map((c) => [
          c.key,
          c.kind === "write" ? { name: c.key, text: c.value, type: "secret_text" } : null,
        ]);
        const type = { "content-type": "application/merge-patch+json" };
        await api("PATCH", `${base}/secrets-bulk`, { secrets: Object.fromEntries(secrets) }, type);
        for (const { key } of changes) done(key);
      },
    };
  },
  choices: {
    script: async ({ api }) => named((await api<{ id: string }[]>("GET", "/workers/scripts")).map((s) => s.id)),
  },
});

export const cloudflarePages = syncing<Cloudflare, "cloudflare-pages">("cloudflare-pages", {
  place({ api }, { project, environment }) {
    const base = `/pages/projects/${part(project)}`;
    type Variables = Record<string, { type: string; value?: string } | null>;
    type Project = { deployment_configs: Record<string, { env_vars?: Variables | null }> };
    return {
      async read() {
        const { deployment_configs } = await api<Project>("GET", base);
        return Object.entries(deployment_configs[environment]?.env_vars ?? {}).map(([key, one]) =>
          one?.type === "plain_text" ? { key, value: one.value ?? "" } : { key },
        );
      },
      async apply(changes, done) {
        const env_vars: Variables = Object.fromEntries(
          changes.map((c) => [c.key, c.kind === "write" ? { type: "secret_text", value: c.value } : null]),
        );
        await api("PATCH", base, { deployment_configs: { [environment]: { env_vars } } });
        for (const { key } of changes) done(key);
      },
    };
  },
  choices: {
    project: async ({ api }) => named((await api<{ name: string }[]>("GET", "/pages/projects")).map((p) => p.name)),
  },
});

export const cloudflareSecretsStore = syncing<Cloudflare, "cloudflare-secrets-store">("cloudflare-secrets-store", {
  place({ api, all }, { store }) {
    const base = `/secrets_store/stores/${part(store)}/secrets`;
    return {
      read: async () =>
        (await all<Secret>(base))
          .filter(({ status }) => status !== "deleted")
          .map(({ id, name, modified }) => ({ key: name, ref: id, mark: modified })),
      apply: oneByOne({
        write: (name, value, was) =>
          was
            ? api("PATCH", `${base}/${was.ref}`, { value })
            : api("POST", base, [{ name, value, scopes: ["workers"], comment: "Managed by Hirz" }]),
        remove: ({ ref }) => api("DELETE", `${base}/${ref}`),
      }),
    };
  },
  choices: {
    store: async ({ all }): Promise<Choice[]> =>
      (await all<{ id: string; name: string }>("/secrets_store/stores")).map(({ id, name }) => ({
        value: id,
        label: name,
      })),
  },
});
