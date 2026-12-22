import type { ConnectionSettings } from "@hirz/contracts";
import { type Fetch, ProviderError, part, rest, slashless } from "../http";
import { allAtOnce, type Choice, syncing } from "../sync";

export function portainerConnection({ url, apiKey }: ConnectionSettings<"portainer">, send: Fetch) {
  const api = rest("Portainer", `${slashless(url)}/api`, { "x-api-key": apiKey }, send);
  return { api, check: async () => (await api("GET", "/users/me")).Username as string };
}
type Portainer = ReturnType<typeof portainerConnection>;
type Pair = { name: string; value: string };
type Stack = {
  Id: number;
  Name: string;
  EndpointId: number;
  Env: Pair[] | null;
  /** 3 is "being deployed", and Portainer takes no change until that is over. */
  Status?: number;
  GitConfig?: { ReferenceName?: string } | null;
};

export const portainerSync = syncing<Portainer, "portainer">("portainer", {
  place({ api }, { stack }) {
    const at = `/stacks/${part(stack)}`;
    let now: Stack;
    const settle = async () => {
      for (let i = 0; i < 60; i++) {
        now = await api<Stack>("GET", at);
        if (now.Status !== 3) return;
        await new Promise((go) => setTimeout(go, 1000));
      }
      throw new ProviderError("Portainer", 503, "busy", "Portainer is still deploying this stack.");
    };
    return allAtOnce(
      async () => {
        await settle();
        return (now.Env ?? []).map(({ name, value }) => ({ key: name, value }));
      },
      // Portainer has one request for the variables and the file. It starts the stack again with both.
      async (next) => {
        const env = [...next].map(([name, value]) => ({ name, value }));
        const where = `?endpointId=${now.EndpointId}`;
        if (now.GitConfig)
          return api("PUT", `${at}/git/redeploy${where}`, {
            env,
            prune: false,
            pullImage: false,
            repositoryReferenceName: now.GitConfig.ReferenceName,
          });
        const { StackFileContent } = await api("GET", `${at}/file`);
        return api("PUT", at + where, { env, prune: false, pullImage: false, stackFileContent: StackFileContent });
      },
    );
  },
  choices: {
    stack: async ({ api }) =>
      (await api<Stack[]>("GET", "/stacks")).map(({ Id, Name }): Choice => ({ value: String(Id), label: Name })),
  },
});
