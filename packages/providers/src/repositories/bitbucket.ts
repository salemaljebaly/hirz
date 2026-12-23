import { basic, type Fetch, part, type Rest } from "../http";
import type { Repositories, RepositoryThere } from "./index";

type Found = { uuid: string; full_name: string; links: { html: { href: string } } };
const there = ({ uuid, full_name, links }: Found): RepositoryThere => ({
  // It is only found inside its workspace.
  id: `${full_name.split("/")[0]}/${uuid}`,
  name: full_name,
  url: links.html.href,
});
const at = (name: string) => `/repositories/${name.split("/").map(part).join("/")}`;

export const bitbucketRepositories = (
  api: Rest,
  all: <T>(path: string) => Promise<T[]>,
  { token, send }: { token: string; send: Fetch },
): Repositories => ({
  async list() {
    const workspaces = await all<{ workspace: { slug: string } }>("/user/workspaces");
    const found = await Promise.all(workspaces.map(({ workspace }) => all<Found>(at(workspace.slug))));
    return found.flat().map(there);
  },
  named: async (name) => there(await api("GET", at(name))),
  again: async (id) => there(await api("GET", at(id))),
  remote: ({ name }) => ({
    ...{ provider: "Bitbucket", url: `https://bitbucket.org/${name.split("/").map(part).join("/")}.git`, send },
    // The mail address of the account is only for the API.
    headers: async () => basic("x-bitbucket-api-token-auth", token),
  }),
  async tell({ id }, url) {
    const body = { description: "Hirz", url, active: true, events: ["repo:push"] };
    return (await api("POST", `${at(id)}/hooks`, body)).uuid;
  },
  untell: ({ id }, hook) => api("DELETE", `${at(id)}/hooks/${part(hook)}`),
});
