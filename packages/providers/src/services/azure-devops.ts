import type { ConnectionSettings } from "@hirz/contracts";
import { basic, type Fetch, part, rest } from "../http";
import { type Choice, syncing, type There } from "../sync";

const version = "api-version=7.1";
export function devopsConnection({ organization, token }: ConnectionSettings<"azure-devops">, send: Fetch) {
  const api = rest("Azure DevOps", `https://dev.azure.com/${part(organization)}`, basic("", token), send);
  return {
    api,
    async check() {
      // A wrong token is answered with a page to sign in, and with "all is well".
      const { authenticatedUser } = await api("GET", "/_apis/connectionData");
      return (authenticatedUser.providerDisplayName ?? organization) as string;
    },
  };
}
type Devops = ReturnType<typeof devopsConnection>;
type Variable = { value: string | null; isSecret?: boolean };
type Group = {
  name: string;
  type: string;
  description?: string;
  modifiedOn: string;
  variables: Record<string, Variable>;
  variableGroupProjectReferences: object[];
};

export const devopsSync = syncing<Devops, "azure-devops">("azure-devops", {
  place({ api }, { project, group }) {
    let now: Group;
    return {
      async read() {
        now = await api<Group>(
          "GET",
          `/${part(project)}/_apis/distributedtask/variablegroups/${part(group)}?${version}`,
        );
        return Object.keys(now.variables ?? {}).map((key): There => ({ key, mark: now.modifiedOn }));
      },
      async apply(changes, done) {
        // A secret that is sent back without its value stays as it is.
        const variables = { ...now.variables };
        for (const change of changes)
          if (change.kind === "write") variables[change.key] = { value: change.value, isSecret: true };
          else delete variables[change.key];
        const { name, type, description, variableGroupProjectReferences } = now;
        await api("PUT", `/_apis/distributedtask/variablegroups/${part(group)}?${version}`, {
          name,
          type,
          description,
          variableGroupProjectReferences,
          variables,
        });
        for (const { key } of changes) done(key);
      },
    };
  },
  choices: {
    project: async ({ api }) =>
      (await api("GET", `/_apis/projects?$top=1000&${version}`)).value.map(
        ({ name }: { name: string }): Choice => ({ value: name, label: name }),
      ),
    group: async ({ api }, { project = "" }) =>
      (await api("GET", `/${part(project)}/_apis/distributedtask/variablegroups?${version}`)).value.map(
        ({ id, name }: { id: number; name: string }): Choice => ({ value: String(id), label: name }),
      ),
  },
});
