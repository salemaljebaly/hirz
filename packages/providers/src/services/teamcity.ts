import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, part, rest, slashless } from "../http";
import { type Choice, oneByOne, syncing } from "../sync";

export function teamcityConnection({ url, token }: ConnectionSettings<"teamcity">, send: Fetch) {
  const api = rest("TeamCity", `${slashless(url)}/app/rest`, bearer(token), send);
  const all = async (path: string, field: string): Promise<Choice[]> =>
    ((await api("GET", `${path}?locator=count:1000&fields=${field}(id,name)`))[field] ?? []).map(
      ({ id, name }: { id: string; name: string }) => ({ value: id, label: name }),
    );
  return { api, all, check: async () => (await api("GET", "/users/current?fields=username")).username as string };
}
type TeamCity = ReturnType<typeof teamcityConnection>;
type Property = { name: string; inherited?: boolean };

export const teamcitySync = syncing<TeamCity, "teamcity">("teamcity", {
  place({ api }, { project, build }) {
    const base = project ? `/projects/id:${part(project)}/parameters` : `/buildTypes/id:${part(build!)}/parameters`;
    return {
      read: async () =>
        ((await api<{ property?: Property[] }>("GET", `${base}?fields=property(name,inherited)`)).property ?? [])
          .filter(({ inherited }) => !inherited)
          .map(({ name }) => ({ key: name })),
      apply: oneByOne({
        write: (name, value) =>
          api("PUT", `${base}/${part(name)}`, {
            name,
            // A single percent sign starts a reference to another parameter.
            value: value.replaceAll("%", "%%"),
            type: { rawValue: "password display='hidden'" },
          }),
        remove: ({ key }) => api("DELETE", `${base}/${part(key)}`),
      }),
    };
  },
  choices: {
    project: ({ all }) => all("/projects", "project"),
    build: ({ all }) => all("/buildTypes", "buildType"),
  },
});
