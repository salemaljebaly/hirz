import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, part, renewing, rest, slashless } from "../http";
import { type Choice, syncing } from "../sync";

export function infisicalConnection(settings: ConnectionSettings<"infisical">, send: Fetch) {
  const base = `${slashless(settings.url)}/api`;
  const open = rest("Infisical", base, {}, send);
  const { clientId, clientSecret } = settings;
  const signIn = renewing(async () => {
    const answer = await open("POST", "/v1/auth/universal-auth/login", { clientId, clientSecret });
    return { token: answer.accessToken as string, until: Date.now() + answer.expiresIn * 1000 };
  });
  const api = rest("Infisical", base, async () => bearer((await signIn()).token), send);
  const projects = async () =>
    (await api<{ workspaces: { id: string; name: string }[] }>("GET", "/v1/workspace")).workspaces;
  return {
    api,
    projects,
    async check() {
      await signIn();
      return clientId;
    },
  };
}
export type Infisical = ReturnType<typeof infisicalConnection>;
type Secret = { secretKey: string; secretValue: string; type: string };

export const infisicalSync = syncing<Infisical, "infisical">("infisical", {
  place({ api }, { project, environment, path }) {
    const where = { workspaceId: project, environment, secretPath: path };
    const query = new URLSearchParams({ ...where, viewSecretValue: "true", expandSecretReferences: "false" });
    return {
      read: async () =>
        (await api<{ secrets: Secret[] }>("GET", `/v3/secrets/raw?${query}`)).secrets
          .filter(({ type }) => type === "shared")
          .map(({ secretKey, secretValue }) => ({ key: secretKey, value: secretValue })),
      async apply(changes, done) {
        const batch = async (method: string, list: typeof changes) => {
          for (let i = 0; i < list.length; i += 100) {
            const some = list.slice(i, i + 100);
            await api(method, "/v3/secrets/batch/raw", {
              ...where,
              secrets: some.map((one) => ({
                secretKey: one.key,
                ...(one.kind === "write" && { secretValue: one.value }),
              })),
            });
            for (const { key } of some) done(key);
          }
        };
        await batch(
          "POST",
          changes.filter((one) => one.kind === "write" && !one.was),
        );
        await batch(
          "PATCH",
          changes.filter((one) => one.kind === "write" && one.was),
        );
        await batch(
          "DELETE",
          changes.filter((one) => one.kind === "delete"),
        );
      },
    };
  },
  choices: {
    project: async ({ projects }) => (await projects()).map(({ id, name }): Choice => ({ value: id, label: name })),
    environment: async ({ api }, { project = "" }) =>
      (await api("GET", `/v1/workspace/${part(project)}`)).workspace.environments.map(
        ({ slug, name }: { slug: string; name: string }): Choice => ({ value: slug, label: name }),
      ),
  },
});
