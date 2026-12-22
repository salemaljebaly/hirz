import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, part, rest, slashless } from "../http";
import { oneByOne, syncing } from "../sync";

export function triggerConnection({ token, url }: ConnectionSettings<"trigger-dev">, send: Fetch) {
  const api = rest("Trigger.dev", `${slashless(url)}/api`, bearer(token), send);
  return { api, check: async () => (await api("GET", "/v2/whoami")).email as string };
}
type Trigger = ReturnType<typeof triggerConnection>;
type Variable = { name: string; value: string; isSecret?: boolean };

export const triggerSync = syncing<Trigger, "trigger-dev">("trigger-dev", {
  place({ api }, { project, environment, hidden }) {
    const base = `/v1/projects/${part(project)}/envvars/${environment}`;
    return {
      read: async () =>
        (await api<Variable[]>("GET", base)).map(({ name, value, isSecret }) => ({
          key: name,
          value: isSecret ? undefined : value,
        })),
      apply: oneByOne({
        write: (name, value, was) =>
          was
            ? api("PUT", `${base}/${name}`, { value })
            : api("POST", `${base}/import`, { variables: { [name]: value }, override: true, isSecret: hidden }),
        remove: ({ key }) => api("DELETE", `${base}/${key}`),
      }),
    };
  },
});
