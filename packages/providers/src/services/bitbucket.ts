import type { ConnectionSettings } from "@hirz/contracts";
import { basic, type Fetch, part, rest } from "../http";
import { bitbucketRepositories } from "../repositories/bitbucket";
import { type Choice, named, oneByOne, pages, syncing } from "../sync";

export function bitbucketConnection({ email, token }: ConnectionSettings<"bitbucket">, send: Fetch) {
  const api = rest("Bitbucket", "https://api.bitbucket.org/2.0", basic(email, token), send);
  const all = <T>(path: string) =>
    pages<T, string>(async (next = `${path}?pagelen=100`) => {
      const answer = await api("GET", next);
      return { items: answer.values, next: answer.next };
    });
  return {
    ...{ api, all, repositories: bitbucketRepositories(api, all, { token, send }) },
    check: async () => (await api("GET", "/user")).display_name as string,
  };
}
type Bitbucket = ReturnType<typeof bitbucketConnection>;
type Variable = { uuid: string; key: string; secured: boolean; system?: boolean };

export const bitbucketSync = syncing<Bitbucket, "bitbucket">("bitbucket", {
  place({ api, all }, { workspace, repository, environment }) {
    const repo = `/repositories/${part(workspace)}/${part(repository ?? "")}`;
    const base = !repository
      ? `/workspaces/${part(workspace)}/pipelines-config/variables`
      : environment
        ? `${repo}/deployments_config/environments/${part(environment)}/variables`
        : `${repo}/pipelines_config/variables`;
    return {
      read: async () =>
        (await all<Variable>(base)).map(({ uuid, key, system }) => ({ key, ref: uuid, fixed: !!system })),
      apply: oneByOne({
        write: (key, value, was) =>
          was
            ? api("PUT", `${base}/${part(was.ref!)}`, { key, value, secured: true })
            : api("POST", base, { key, value, secured: true }),
        remove: ({ ref }) => api("DELETE", `${base}/${part(ref!)}`),
      }),
    };
  },
  choices: {
    workspace: async ({ all }) =>
      named((await all<{ workspace: { slug: string } }>("/user/workspaces")).map((one) => one.workspace.slug)),
    repository: async ({ all }, { workspace = "" }) =>
      named((await all<{ slug: string }>(`/repositories/${part(workspace)}`)).map(({ slug }) => slug)),
    environment: async ({ all }, { workspace = "", repository = "" }) =>
      (
        await all<{ uuid: string; name: string }>(`/repositories/${part(workspace)}/${part(repository)}/environments`)
      ).map(({ uuid, name }): Choice => ({ value: uuid, label: name })),
  },
});
