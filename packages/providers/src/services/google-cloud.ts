import type { ConnectionSettings } from "@hirz/contracts";
import { gcpFromKey } from "../gcp";
import { bearer, type Fetch, orNone, ProviderError, part, rest } from "../http";
import { type Choice, oneByOne, pages, syncing, valuesOf } from "../sync";

export function googleConnection({ key }: ConnectionSettings<"google-cloud">, send: Fetch) {
  let account: { client_email: string; private_key: string; project_id: string };
  try {
    account = JSON.parse(key);
    if (!account.client_email || !account.private_key) throw new Error("incomplete");
  } catch {
    throw new ProviderError("Google Cloud", 401, "bad_key", "This is not the key file of a service account.");
  }
  // The address for tokens comes from us and not from the file.
  const token = gcpFromKey({ client_email: account.client_email, private_key: account.private_key }, send);
  const service = (base: string) => rest("Google Cloud", base, async () => bearer((await token()).token), send);
  return {
    service,
    project: account.project_id,
    /** Whether another key file works. */
    signIn: (file: string) => gcpFromKey(JSON.parse(file), send)(),
    async check() {
      await token();
      return account.client_email;
    },
  };
}
export type Google = ReturnType<typeof googleConnection>;

export const googleSecretManager = syncing<Google, "gcp-secret-manager">("gcp-secret-manager", {
  place({ service }, { project, location }) {
    const api = service("https://secretmanager.googleapis.com/v1");
    const base = `/projects/${part(project)}/secrets`;
    const replication = location ? { userManaged: { replicas: [{ location }] } } : { automatic: {} };
    const isThere = (error: unknown) => error instanceof ProviderError && error.status === 409;
    return {
      async read(wanted) {
        const all = await pages<{ name: string }, string>(async (page) => {
          const answer = await api("GET", `${base}?pageSize=1000${page ? `&pageToken=${part(page)}` : ""}`);
          return { items: answer.secrets ?? [], next: answer.nextPageToken };
        });
        const there = all.map(({ name }) => ({ key: name.split("/").at(-1)! }));
        // Google counts requests by the minute, so this goes a little slower.
        return valuesOf(
          there,
          wanted,
          async ({ key }) => {
            const found = await orNone(api("GET", `${base}/${key}/versions/latest:access`));
            return found && Buffer.from(found.payload.data ?? "", "base64").toString();
          },
          4,
        );
      },
      apply: oneByOne({
        async write(key, value, was) {
          // A secret without any version counts as missing, but its name is taken.
          if (!was)
            await api("POST", `${base}?secretId=${key}`, { replication }).catch((error) => {
              if (!isThere(error)) throw error;
            });
          await api("POST", `${base}/${key}:addVersion`, { payload: { data: Buffer.from(value).toString("base64") } });
        },
        remove: ({ key }) => api("DELETE", `${base}/${key}`),
      }),
    };
  },
  choices: {
    project: async ({ service }) => {
      const api = service("https://cloudresourcemanager.googleapis.com/v3");
      const all = await pages<{ projectId: string; displayName?: string }, string>(async (page) => {
        const answer = await api("GET", `/projects:search?pageSize=500${page ? `&pageToken=${part(page)}` : ""}`);
        return { items: answer.projects ?? [], next: answer.nextPageToken };
      });
      return all.map(({ projectId, displayName }): Choice => ({ value: projectId, label: displayName ?? projectId }));
    },
  },
});
