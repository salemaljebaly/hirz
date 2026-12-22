import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, graphql, ProviderError, rest } from "../http";
import { type Choice, syncing } from "../sync";

export function railwayConnection({ token }: ConnectionSettings<"railway">, send: Fetch) {
  const api = graphql("Railway", rest("Railway", "https://backboard.railway.com/graphql/v2", bearer(token), send));
  return {
    api,
    async check() {
      // A token of a workspace belongs to nobody, so there is no "me" for it.
      const me = await api("query { me { email } }").catch((error) => {
        if (error instanceof ProviderError && !error.mayPass) return undefined;
        throw error;
      });
      if (me) return me.me.email as string;
      await api("query { projects(first: 1) { edges { node { id } } } }");
      return "Railway";
    },
  };
}
type Railway = ReturnType<typeof railwayConnection>;
type Edges<T> = { edges: { node: T }[] };
type Named = { id: string; name: string };
const listed = ({ edges }: Edges<Named>): Choice[] => edges.map(({ node }) => ({ value: node.id, label: node.name }));

export const railwaySync = syncing<Railway, "railway">("railway", {
  place({ api }, { project, environment, service, deploy }) {
    const place = { projectId: project, environmentId: environment, serviceId: service ?? null };
    return {
      async read() {
        const { variables } = await api<{ variables: Record<string, string> }>(
          `query ($projectId: String!, $environmentId: String!, $serviceId: String) {
            variables(projectId: $projectId, environmentId: $environmentId, serviceId: $serviceId, unrendered: true) }`,
          place,
        );
        return Object.entries(variables).map(([key, value]) => ({ key, value, fixed: key.startsWith("RAILWAY_") }));
      },
      async apply(changes, done) {
        const writes = changes.filter((change) => change.kind === "write");
        if (writes.length)
          await api("mutation ($input: VariableCollectionUpsertInput!) { variableCollectionUpsert(input: $input) }", {
            input: {
              ...place,
              variables: Object.fromEntries(writes.map(({ key, value }) => [key, value])),
              replace: false,
              skipDeploys: !deploy,
            },
          });
        for (const { key } of writes) done(key);
        for (const { key, kind } of changes) {
          if (kind !== "delete") continue;
          await api("mutation ($input: VariableDeleteInput!) { variableDelete(input: $input) }", {
            input: { ...place, name: key },
          });
          done(key);
        }
      },
    };
  },
  choices: {
    project: async ({ api }) =>
      listed((await api("query { projects(first: 500) { edges { node { id name } } } }")).projects),
    environment: async ({ api }, { project }) =>
      listed(
        (
          await api("query ($id: String!) { project(id: $id) { environments { edges { node { id name } } } } }", {
            id: project,
          })
        ).project.environments,
      ),
    service: async ({ api }, { project }) =>
      listed(
        (
          await api("query ($id: String!) { project(id: $id) { services { edges { node { id name } } } } }", {
            id: project,
          })
        ).project.services,
      ),
  },
});
