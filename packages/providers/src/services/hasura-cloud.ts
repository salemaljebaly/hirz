import type { ConnectionSettings } from "@hirz/contracts";
import { type Fetch, graphql, rest } from "../http";
import { syncing } from "../sync";

export function hasuraConnection({ token }: ConnectionSettings<"hasura-cloud">, send: Fetch) {
  const api = rest("Hasura Cloud", "https://data.pro.hasura.io", { authorization: `pat ${token}` }, send);
  const ask = graphql("Hasura Cloud", api, "/v1/graphql");
  const projects = async () =>
    (await ask<{ projects: { name: string; tenant: { id: string } | null }[] }>("{ projects { name tenant { id } } }"))
      .projects;
  return { ask, projects, check: async () => (await projects())[0]?.name ?? "Hasura Cloud" };
}
type Hasura = ReturnType<typeof hasuraConnection>;
type Answer = { hash: string; envVars: Record<string, string> };

export const hasuraSync = syncing<Hasura, "hasura-cloud">("hasura-cloud", {
  place({ ask }, { project }) {
    let hash = "";
    return {
      async read() {
        const { getTenantEnv: now } = await ask<{ getTenantEnv: Answer }>(
          "query($id: uuid!) { getTenantEnv(tenantId: $id) { hash envVars } }",
          { id: project },
        );
        hash = now.hash;
        return Object.entries(now.envVars).map(([key, value]) => ({ key, value: String(value) }));
      },
      // The hash of what was read goes along, so a change in between is refused.
      async apply(changes, done) {
        const envs = changes.flatMap((one) => (one.kind === "write" ? [{ key: one.key, value: one.value }] : []));
        const gone = changes.filter((one) => one.kind === "delete").map(({ key }) => key);
        if (envs.length) {
          const { updateTenantEnv: now } = await ask<{ updateTenantEnv: Answer }>(
            "mutation($id: uuid!, $hash: String!, $envs: [UpdateEnvObject!]!) " +
              "{ updateTenantEnv(tenantId: $id, currentHash: $hash, envs: $envs) { hash envVars } }",
            { id: project, hash, envs },
          );
          hash = now.hash;
          for (const { key } of envs) done(key);
        }
        if (!gone.length) return;
        await ask(
          "mutation($id: uuid!, $hash: String!, $gone: [String!]!) " +
            "{ deleteTenantEnv(tenantId: $id, currentHash: $hash, deleteEnvs: $gone) { hash envVars } }",
          { id: project, hash, gone },
        );
        for (const key of gone) done(key);
      },
    };
  },
  choices: {
    project: async ({ projects }) =>
      (await projects()).flatMap(({ name, tenant }) => (tenant ? [{ value: tenant.id, label: name }] : [])),
  },
});
