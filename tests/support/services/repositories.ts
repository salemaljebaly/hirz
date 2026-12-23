import type { RepositoryKind } from "@hirz/contracts";
import { gitServer } from "../git-server";
import type { Repository } from "../repository";
import { answers, type StandIn, withToken } from "./stand-in";

type Hook = { id: string; url: string };
/** What happens at a service that keeps repositories, as its documentation says. */
export class RepositoryHost {
  hooks: Hook[] = [];
  /** Without the right to add webhooks, everything else still works. */
  mayTell = true;
  /** The names that repositories have now, by their id. */
  names = new Map<string, string>();
  readonly git: Record<string, Repository> = {};
  constructor(
    readonly connection: StandIn["connection"],
    /** What git has to say as its user name. */
    readonly user: string,
    readonly url: string,
    /** What the service sends after a push. */
    readonly payload: (hash: string) => object,
    routes: (host: RepositoryHost) => StandIn["routes"],
  ) {
    this.routes = routes(this);
  }
  readonly routes: StandIn["routes"];
  add(id: string, name: string, repository: Repository) {
    this.names.set(id, name);
    this.git[name] = repository;
    // Like the real ones: a commit can be had by its name, and large files can be left out.
    repository.git("config", "uploadpack.allowAnySHA1InWant", "true");
    repository.git("config", "uploadpack.allowFilter", "true");
  }
  rename(id: string, name: string) {
    const old = this.names.get(id)!;
    this.git[name] = this.git[old]!;
    delete this.git[old];
    this.names.set(id, name);
  }
  idOf = (name: string) => [...this.names].find(([, one]) => one === name)?.[0];
  hook(url: string): Hook | number {
    if (!this.mayTell) return 403;
    const made = { id: `${this.hooks.length + 7}`, url };
    this.hooks.push(made);
    return made;
  }
  unhook(id: string) {
    const at = this.hooks.findIndex((one) => one.id === id);
    if (at < 0) return 404;
    this.hooks.splice(at, 1);
    return undefined;
  }
}
const token = "repository-token";
const site = (host: RepositoryHost) => {
  const server = gitServer(host.git, { password: token });
  return async (request: Request) => {
    const answer = await server.answer(request);
    const { user } = server.asked.at(-1)!;
    if (user !== host.user) throw new Error(`git signs in as ${user}`);
    return answer;
  };
};

export const repositoryHosts: Record<Exclude<RepositoryKind, "github-app">, () => RepositoryHost> = {
  github: () =>
    new RepositoryHost(
      ["github", { token }],
      "x-access-token",
      "https://github.com",
      (hash) => ({ ref: "refs/heads/main", before: "0".repeat(40), after: hash, commits: [] }),
      (host) => {
        const shown = (id: string | undefined) => {
          const name = id && host.names.get(id);
          return name ? { id: Number(id), full_name: name, html_url: `https://github.com/${name}` } : 404;
        };
        return {
          "github.com": site(host),
          "api.github.com": answers(
            {
              "GET /user": () => ({ login: "octo" }),
              "GET /user/repos": () => [...host.names.keys()].map(shown),
              "GET /repos/{owner}/{name}": ({ params }) => shown(host.idOf(`${params.owner}/${params.name}`)),
              "GET /repositories/{id}": ({ params }) => shown(params.id),
              "POST /repos/{owner}/{name}/hooks": ({ body }) => {
                if (body.config.content_type !== "json" || String(body.events) !== "push") return 422;
                const made = host.hook(body.config.url);
                return typeof made === "number" ? made : { id: Number(made.id) };
              },
              "DELETE /repos/{owner}/{name}/hooks/{hook}": ({ params }) => host.unhook(params.hook!),
            },
            withToken(token),
          ),
        };
      },
    ),
  gitlab: () =>
    new RepositoryHost(
      ["gitlab", { token }],
      "oauth2",
      "https://gitlab.com",
      (hash) => ({ object_kind: "push", before: "0".repeat(40), after: hash, ref: "refs/heads/main" }),
      (host) => {
        const git = site(host);
        const shown = (key: string) => {
          const id = host.names.has(key) ? key : host.idOf(key);
          const name = id && host.names.get(id);
          return name ? { id: Number(id), path_with_namespace: name, web_url: `https://gitlab.com/${name}` } : 404;
        };
        const api = answers(
          {
            "GET /api/v4/user": () => ({ username: "fox" }),
            "GET /api/v4/projects": () => [...host.names.keys()].map(shown),
            "GET /api/v4/projects/{id}": ({ params }) => shown(params.id!),
            "POST /api/v4/projects/{id}/hooks": ({ body }) => {
              const made = body.push_events && host.hook(body.url);
              return typeof made === "object" ? { id: Number(made.id) } : (made ?? 400);
            },
            "DELETE /api/v4/projects/{id}/hooks/{hook}": ({ params }) => host.unhook(params.hook!),
          },
          withToken(token, "private-token", ""),
        );
        return {
          "gitlab.com": (request) => (new URL(request.url).pathname.startsWith("/api/") ? api(request) : git(request)),
        };
      },
    ),
  bitbucket: () =>
    new RepositoryHost(
      ["bitbucket", { email: "me@example.com", token }],
      "x-bitbucket-api-token-auth",
      "https://bitbucket.org",
      (hash) => ({ push: { changes: [{ new: { name: "main", target: { hash } } }] } }),
      (host) => {
        const shown = (id: string | undefined) => {
          const name = id && host.names.get(id);
          return name
            ? { uuid: `{${id}}`, full_name: name, links: { html: { href: `https://bitbucket.org/${name}` } } }
            : 404;
        };
        const find = (workspace: string, key: string) =>
          shown(/^\{(.+)\}$/.exec(key)?.[1] ?? host.idOf(`${workspace}/${key}`));
        return {
          "bitbucket.org": site(host),
          "api.bitbucket.org": answers(
            {
              "GET /2.0/user": () => ({ display_name: "Me" }),
              "GET /2.0/user/workspaces": () => ({ values: [{ workspace: { slug: "acme" } }] }),
              "GET /2.0/repositories/{workspace}": () => ({ values: [...host.names.keys()].map(shown) }),
              "GET /2.0/repositories/{workspace}/{key}": ({ params }) => find(params.workspace!, params.key!),
              "POST /2.0/repositories/{workspace}/{key}/hooks": ({ body }) => {
                if (String(body.events) !== "repo:push" || !body.active) return 400;
                const made = host.hook(body.url);
                return typeof made === "number" ? made : { uuid: `{${made.id}}` };
              },
              "DELETE /2.0/repositories/{workspace}/{key}/hooks/{hook}": ({ params }) =>
                host.unhook(params.hook!.slice(1, -1)),
            },
            {
              allowed: (request) => request.headers.get("authorization") === `Basic ${btoa(`me@example.com:${token}`)}`,
            },
          ),
        };
      },
    ),
};
