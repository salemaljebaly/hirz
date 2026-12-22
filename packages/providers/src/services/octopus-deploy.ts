import type { ConnectionSettings } from "@hirz/contracts";
import { type Fetch, part, rest, slashless } from "../http";
import { type Choice, syncing, type There } from "../sync";

export function octopusConnection({ url, apiKey }: ConnectionSettings<"octopus-deploy">, send: Fetch) {
  const api = rest("Octopus Deploy", `${slashless(url)}/api`, { "x-octopus-apikey": apiKey }, send);
  const all = async (path: string): Promise<Choice[]> =>
    (await api<{ Id: string; Name: string }[]>("GET", path)).map(({ Id, Name }) => ({ value: Id, label: Name }));
  return { api, all, check: async () => (await api("GET", "/users/me")).DisplayName as string };
}
type Octopus = ReturnType<typeof octopusConnection>;
type Variable = {
  Id?: string;
  Name: string;
  Value: string | null;
  Type: string;
  IsSensitive: boolean;
  Scope: Record<string, string[]>;
};
type Variables = { Version: number; Variables: Variable[] };

export const octopusSync = syncing<Octopus, "octopus-deploy">("octopus-deploy", {
  place({ api }, { space, project, environment }) {
    let at: Promise<string> | undefined;
    let now: Variables;
    /** The same scope as ours and no other one. A name can be there once for each scope. */
    const here = ({ Scope = {} }: Variable) => {
      const scopes = Object.entries(Scope).filter(([, values]) => values.length);
      if (!environment) return !scopes.length;
      return scopes.length === 1 && scopes[0]![0] === "Environment" && scopes[0]![1].join() === environment;
    };
    return {
      async read() {
        at ??= api("GET", `/${part(space)}/projects/${part(project)}`).then(
          ({ VariableSetId }) => `/${part(space)}/variables/${part(VariableSetId)}`,
        );
        now = await api<Variables>("GET", await at);
        return now.Variables.filter(here).map(({ Name }): There => ({ key: Name, mark: String(now.Version) }));
      },
      async apply(changes, done) {
        const values = new Map(changes.map((change) => [change.key, change]));
        const kept = now.Variables.filter((one) => !here(one) || !values.has(one.Name));
        const ids = new Map(now.Variables.filter(here).map((one) => [one.Name, one.Id]));
        const written = changes.flatMap((change): Variable[] => {
          if (change.kind === "delete") return [];
          const Id = ids.get(change.key);
          return [
            {
              ...(Id && { Id }),
              Name: change.key,
              // The start of an expression, unless there are two signs.
              Value: change.value.replaceAll("#{", "##{"),
              Type: "Sensitive",
              IsSensitive: true,
              Scope: environment ? { Environment: [environment] } : {},
            },
          ];
        });
        // The version is part of what is sent, so a change in between is refused.
        await api("PUT", await at!, { ...now, Variables: [...kept, ...written] });
        for (const { key } of changes) done(key);
      },
    };
  },
  choices: {
    space: ({ all }) => all("/spaces/all"),
    project: ({ all }, { space = "" }) => all(`/${part(space)}/projects/all`),
    environment: ({ all }, { space = "" }) => all(`/${part(space)}/environments/all`),
  },
});
