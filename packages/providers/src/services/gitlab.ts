import type { ConnectionSettings } from "@hirz/contracts";
import { type Fetch, part, rest, slashless } from "../http";
import { gitlabRepositories } from "../repositories/gitlab";
import { type Choice, oneByOne, pages, syncing } from "../sync";

export function gitlabConnection({ token, url }: ConnectionSettings<"gitlab">, send: Fetch) {
  const api = rest("GitLab", `${slashless(url)}/api/v4`, { "private-token": token }, send);
  const all = <T>(path: string) =>
    pages<T, number>(async (page = 1) => {
      const items = await api<T[]>("GET", `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      return { items, next: items.length === 100 ? page + 1 : null };
    });
  /** Whether another token works. */
  const signIn = (other: string) =>
    rest("GitLab", `${slashless(url)}/api/v4`, { "private-token": other }, send)("GET", "/user");
  return {
    ...{ api, all, signIn, repositories: gitlabRepositories(api, all, { base: slashless(url), token, send }) },
    check: async () => (await api("GET", "/user")).username as string,
  };
}
type GitLab = ReturnType<typeof gitlabConnection>;
type Variable = {
  key: string;
  value: string | null;
  hidden?: boolean;
  environment_scope: string;
  variable_type: string;
};
/** What GitLab can hide in the logs of a job. It refuses to mask anything else. */
const maskable = /^[\w+/=@:.~-]{8,}$/;

export const gitlabSync = syncing<GitLab, "gitlab">("gitlab", {
  place({ api, all }, { project, group, environment, masked, protected: guarded }) {
    const base = project ? `/projects/${part(project)}/variables` : `/groups/${part(group!)}/variables`;
    const one = (key: string) => `${base}/${part(key)}?filter[environment_scope]=${part(environment)}`;
    return {
      read: async () =>
        (await all<Variable>(base))
          .filter(({ environment_scope }) => environment_scope === environment)
          .map(({ key, value, hidden }) => ({ key, value: hidden ? undefined : (value ?? undefined) })),
      apply: oneByOne({
        write(key, value, was) {
          // Raw, or GitLab puts other variables in place of everything after a dollar sign.
          const body = { value, raw: true, masked: masked && maskable.test(value), protected: guarded };
          return was
            ? api("PUT", one(key), { ...body, environment_scope: environment })
            : api("POST", base, { key, ...body, environment_scope: environment });
        },
        remove: ({ key }) => api("DELETE", one(key)),
      }),
    };
  },
  choices: {
    project: async ({ all }) =>
      (await all<{ id: number; path_with_namespace: string }>("/projects?min_access_level=40&simple=true")).map(
        ({ id, path_with_namespace }): Choice => ({ value: String(id), label: path_with_namespace }),
      ),
    group: async ({ all }) =>
      (await all<{ id: number; full_path: string }>("/groups?min_access_level=50")).map(
        ({ id, full_path }): Choice => ({ value: String(id), label: full_path }),
      ),
  },
});
