import type { ConnectionSettings } from "@hirz/contracts";
import { type Fetch, part, rest } from "../http";
import { type Choice, oneByOne, syncing } from "../sync";

export function qoveryConnection({ token }: ConnectionSettings<"qovery">, send: Fetch) {
  const api = rest("Qovery", "https://api.qovery.com", { authorization: `Token ${token}` }, send);
  type Named = { id: string; name: string };
  const list = async (path: string): Promise<Choice[]> =>
    (await api<{ results: Named[] }>("GET", path)).results.map(({ id, name }) => ({ value: id, label: name }));
  return { api, list, check: async () => (await list("/organization"))[0]?.label ?? "Qovery" };
}
type Qovery = ReturnType<typeof qoveryConnection>;
type Variable = {
  id: string;
  key: string;
  value: string | null;
  is_secret: boolean;
  scope: string;
  created_at: string;
  updated_at?: string;
};
const paths = { APPLICATION: "application", CONTAINER: "container", JOB: "job", HELM: "helm" };

export const qoverySync = syncing<Qovery, "qovery">("qovery", {
  place({ api }, { scope, parent }) {
    return {
      async read() {
        const search = new URLSearchParams({ parent_id: parent, scope });
        const { results } = await api<{ results: Variable[] }>("GET", `/variable?${search}`);
        return results
          .filter((one) => one.scope === scope)
          .map(({ id, key, value, is_secret, updated_at, created_at }) => ({
            key,
            ref: id,
            mark: updated_at ?? created_at,
            ...(!is_secret && { value: value ?? "" }),
          }));
      },
      apply: oneByOne({
        write: (key, value, was) =>
          was
            ? api("PUT", `/variable/${was.ref}`, { key, value })
            : api("POST", "/variable", {
                key,
                value,
                is_secret: true,
                variable_scope: scope,
                variable_parent_id: parent,
              }),
        remove: ({ ref }) => api("DELETE", `/variable/${ref}`),
      }),
    };
  },
  choices: {
    async parent({ list }, { scope = "PROJECT" }) {
      const inside = async (parents: Choice[], path: (id: string) => string): Promise<Choice[]> =>
        (
          await Promise.all(
            parents.map(async (up) =>
              (await list(path(up.value))).map(({ value, label }) => ({ value, label: `${up.label} / ${label}` })),
            ),
          )
        ).flat();
      const projects = await inside(await list("/organization"), (id) => `/organization/${id}/project`);
      if (scope === "PROJECT") return projects;
      const environments = await inside(projects, (id) => `/project/${id}/environment`);
      if (scope === "ENVIRONMENT") return environments;
      return inside(environments, (id) => `/environment/${id}/${paths[scope]}`);
    },
  },
});
