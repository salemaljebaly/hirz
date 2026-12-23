import { basic, type Fetch, part, type Rest } from "../http";
import type { Repositories, RepositoryThere } from "./index";

export type GitHubDoor = { base: string; send: Fetch; password: () => Promise<string>; app?: true };
type Found = { id: number; full_name: string; html_url: string };
const there = ({ id, full_name, html_url }: Found): RepositoryThere => ({
  id: String(id),
  name: full_name,
  url: html_url,
});
const nameOf = (name: string) => name.split("/").map(part).join("/");
/** git answers beside the API: at github.com, at the name of a tenant, or on the same server of your own. */
const siteOf = (base: string) => {
  const url = new URL(base);
  url.hostname = url.hostname.replace(/^api\./, "");
  return url.origin;
};

export const githubRepositories = (
  api: Rest,
  all: <T>(path: string, field?: string) => Promise<T[]>,
  { base, send, password, app }: GitHubDoor,
): Repositories => ({
  list: async () =>
    (
      await (app ? all<Found>("/installation/repositories", "repositories") : all<Found>("/user/repos?sort=pushed"))
    ).map(there),
  named: async (name) => there(await api("GET", `/repos/${nameOf(name)}`)),
  again: async (id) => there(await api("GET", `/repositories/${part(id)}`)),
  remote: ({ name }) => ({
    ...{ provider: "GitHub", url: `${siteOf(base)}/${nameOf(name)}.git`, send },
    headers: async () => basic("x-access-token", await password()),
  }),
  async tell({ name }, url) {
    const body = { name: "web", events: ["push"], active: true, config: { url, content_type: "json" } };
    return String((await api("POST", `/repos/${nameOf(name)}/hooks`, body)).id);
  },
  untell: ({ name }, hook) => api("DELETE", `/repos/${nameOf(name)}/hooks/${part(hook)}`),
});
