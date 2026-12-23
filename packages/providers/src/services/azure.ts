import type { ConnectionSettings } from "@hirz/contracts";
import { azureFromApp } from "../azure";
import { bearer, type Fetch, orNone, ProviderError, part, rest } from "../http";
import { type Choice, oneByOne, pages, syncing, valuesOf } from "../sync";

export const graph = "https://graph.microsoft.com";
export function azureConnection(app: ConnectionSettings<"azure">, send: Fetch) {
  /** Every service of Azure wants a token of its own. */
  const service = (base: string, resource: string) => {
    const token = azureFromApp(app, resource, send);
    return rest("Azure", base, async () => bearer((await token()).token), send);
  };
  return {
    service,
    tenant: app.tenantId,
    /** Whether another client secret of the same tenant works. A new one is known everywhere after some seconds. */
    async signIn(clientId: string, clientSecret: string) {
      for (let i = 0; ; i++)
        try {
          return await azureFromApp({ ...app, clientId, clientSecret }, graph, send)();
        } catch (error) {
          if (i === 15 || !(error instanceof ProviderError && error.denied)) throw error;
          await Bun.sleep(2000);
        }
    },
    async check() {
      await azureFromApp(app, graph, send)();
      return app.clientId;
    },
  };
}
export type Azure = ReturnType<typeof azureConnection>;
const has = (error: unknown, status: number) => error instanceof ProviderError && error.status === status;

export function vaultOf({ service }: Azure, vault: string) {
  const base = vault.startsWith("https://") ? vault.replace(/\/$/, "") : `https://${vault}.vault.azure.net`;
  // The part after the name of the vault is also the name of the service that the token is for.
  return {
    api: service(base, `https://${new URL(base).host.split(".").slice(1).join(".")}`),
    version: "api-version=7.6",
  };
}
export const azureKeyVault = syncing<Azure, "azure-key-vault">("azure-key-vault", {
  place(azure, { vault }) {
    const { api, version } = vaultOf(azure, vault);
    type Entry = { id: string; managed?: boolean };
    const put = (key: string, value: string) => api("PUT", `/secrets/${key}?${version}`, { value });
    return {
      async read(wanted) {
        const all = await pages<Entry, string>(async (next = `/secrets?${version}&maxresults=25`) => {
          const answer = await api("GET", next);
          return { items: answer.value, next: answer.nextLink };
        });
        const there = all.map(({ id, managed }) => ({ key: id.split("/").at(-1)!, fixed: !!managed }));
        return valuesOf(
          there,
          wanted,
          async ({ key }) => (await orNone(api("GET", `/secrets/${key}?${version}`)))?.value,
        );
      },
      apply: oneByOne({
        async write(key, value) {
          try {
            await put(key, value);
          } catch (error) {
            // A deleted secret keeps its name for some time, and can be brought back.
            if (!has(error, 409)) throw error;
            await orNone(api("POST", `/deletedsecrets/${key}/recover?${version}`));
            for (let i = 0; ; i++) {
              await new Promise((go) => setTimeout(go, 1000));
              try {
                return await put(key, value);
              } catch (again) {
                if (!has(again, 409) || i === 20) throw again;
              }
            }
          }
        },
        remove: ({ key }) => api("DELETE", `/secrets/${key}?${version}`),
      }),
    };
  },
});

export const azureAppConfiguration = syncing<Azure, "azure-app-configuration">("azure-app-configuration", {
  place({ service }, { store, label }) {
    const base = `https://${store}.azconfig.io`;
    const api = service(base, base);
    const query = (label?: string) => `label=${label === undefined ? "%00" : part(label)}&api-version=2023-11-01`;
    type Entry = { key: string; value: string; etag: string; locked: boolean; content_type: string | null };
    let kinds = new Map<string, string | null>();
    return {
      async read() {
        const all = await pages<Entry, string>(async (next = `/kv?key=*&${query(label)}`) => {
          const answer = await api("GET", next);
          return { items: answer.items, next: answer["@nextLink"] };
        });
        kinds = new Map(all.map(({ key, content_type }) => [key, content_type]));
        return all.map(({ key, value, etag, locked }) => ({ key, value, ref: etag, fixed: locked }));
      },
      apply: oneByOne({
        // Refused when somebody changed it after it was read.
        write: (key, value, was) =>
          api(
            "PUT",
            `/kv/${part(key)}?${label === undefined ? "" : `label=${part(label)}&`}api-version=2023-11-01`,
            { value, content_type: kinds.get(key) ?? "" },
            {
              headers: {
                "content-type": "application/vnd.microsoft.appconfig.kv+json",
                ...(was ? { "if-match": `"${was.ref}"` } : { "if-none-match": "*" }),
              },
            },
          ),
        remove: ({ key }) =>
          api("DELETE", `/kv/${part(key)}?${label === undefined ? "" : `label=${part(label)}&`}api-version=2023-11-01`),
      }),
    };
  },
});

export const entraScim = syncing<Azure, "azure-entra-id-scim">("azure-entra-id-scim", {
  place({ service }, { application }) {
    const api = service(`${graph}/v1.0`, graph);
    const at = `/servicePrincipals/${part(application)}`;
    return {
      async read(wanted) {
        // Entra ID never tells what is stored, only whether the application is there.
        await api("GET", `${at}?$select=id`);
        return [...wanted].map((key) => ({ key }));
      },
      async apply(changes, done) {
        const value = changes.flatMap((one) => (one.kind === "write" ? [{ key: one.key, value: one.value }] : []));
        await api("PUT", `${at}/synchronization/secrets`, { value });
        for (const { key } of changes) done(key);
      },
    };
  },
  choices: {
    application: async ({ service }) => {
      const api = service(`${graph}/v1.0`, graph);
      const all = await pages<{ id: string; displayName: string }, string>(
        async (
          next = "/servicePrincipals?$select=id,displayName&$top=999&$filter=tags/any(t:t eq 'WindowsAzureActiveDirectoryIntegratedApp')",
        ) => {
          const answer = await api("GET", next);
          return { items: answer.value, next: answer["@odata.nextLink"] };
        },
      );
      return all.map(({ id, displayName }): Choice => ({ value: id, label: displayName }));
    },
  },
});
