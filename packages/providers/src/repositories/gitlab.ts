import { basic, type Fetch, part, type Rest } from "../http";
import type { Repositories, RepositoryThere } from "./index";

type Found = { id: number; path_with_namespace: string; web_url: string };
const there = ({ id, path_with_namespace, web_url }: Found): RepositoryThere => ({
  id: String(id),
  name: path_with_namespace,
  url: web_url,
});

export const gitlabRepositories = (
  api: Rest,
  all: <T>(path: string) => Promise<T[]>,
  { base, token, send }: { base: string; token: string; send: Fetch },
): Repositories => ({
  // A reporter is the first who may read the code.
  list: async () =>
    (await all<Found>("/projects?membership=true&min_access_level=20&simple=true&order_by=last_activity_at")).map(
      there,
    ),
  named: async (name) => there(await api("GET", `/projects/${part(name)}`)),
  again: async (id) => there(await api("GET", `/projects/${part(id)}`)),
  remote: ({ name }) => ({
    ...{ provider: "GitLab", url: `${base}/${name.split("/").map(part).join("/")}.git`, send },
    headers: async () => basic("oauth2", token),
  }),
  async tell({ id }, url) {
    const body = { url, push_events: true, tag_push_events: true, enable_ssl_verification: true };
    return String((await api("POST", `/projects/${part(id)}/hooks`, body)).id);
  },
  untell: ({ id }, hook) => api("DELETE", `/projects/${part(id)}/hooks/${part(hook)}`),
});
