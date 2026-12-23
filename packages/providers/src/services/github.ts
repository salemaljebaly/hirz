import { createSign } from "node:crypto";
import type { ConnectionSettings } from "@hirz/contracts";
import { sealedBox } from "@hirz/crypto";
import { bearer, type Fetch, orNone, part, type Rest, renewing, rest, slashless } from "../http";
import { type GitHubDoor, githubRepositories } from "../repositories/github";
import { type Choice, named, oneByOne, pages, syncing } from "../sync";

const facts = { "x-github-api-version": "2026-03-10", accept: "application/vnd.github+json" };
type Secret = { name: string; updated_at: string };

function github(api: Rest, check: () => Promise<string>, door: GitHubDoor) {
  /** Lists come in pages of a hundred. */
  const all = <T>(path: string, field?: string) => {
    const sign = path.includes("?") ? "&" : "?";
    return pages<T, number>(async (page = 1) => {
      const answer = await api("GET", `${path}${sign}per_page=100&page=${page}`);
      const items: T[] = field ? answer[field] : answer;
      return { items, next: items.length === 100 ? page + 1 : null };
    });
  };
  return { api, all, check, repositories: githubRepositories(api, all, door) };
}
export type GitHub = ReturnType<typeof github>;

export function githubToken({ token, url }: ConnectionSettings<"github">, send: Fetch): GitHub {
  const base = slashless(url);
  const api = rest("GitHub", base, { ...facts, ...bearer(token) }, send);
  return github(api, async () => (await api("GET", "/user")).login, { base, send, password: async () => token });
}
export function githubApp(settings: ConnectionSettings<"github-app">, send: Fetch) {
  const base = slashless(settings.url);
  const asApp = () => {
    const now = Math.floor(Date.now() / 1000);
    const write = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const text = `${write({ alg: "RS256", typ: "JWT" })}.${write({ iat: now - 60, exp: now + 540, iss: settings.appId })}`;
    return `${text}.${createSign("RSA-SHA256").update(text).sign(settings.privateKey, "base64url")}`;
  };
  const app = rest("GitHub", base, async () => ({ ...facts, ...bearer(asApp()) }), send);
  const token = renewing(async () => {
    const answer = await app("POST", `/app/installations/${part(settings.installationId)}/access_tokens`);
    return { token: answer.token as string, until: Date.parse(answer.expires_at) };
  });
  const api = rest("GitHub", base, async () => ({ ...facts, ...bearer((await token()).token) }), send);
  const account = async () => {
    const { slug } = await app("GET", "/app");
    await token();
    return `${slug}[bot]`;
  };
  const service = github(api, account, { base, send, app: true, password: async () => (await token()).token });
  return Object.assign(service, {
    /** A token with fewer rights than the app has. */
    tokenFor: (body: object): Promise<{ token: string; expires_at: string }> =>
      app("POST", `/app/installations/${part(settings.installationId)}/access_tokens`, body),
    // Only the token itself can end it.
    endToken: (token: string) =>
      rest("GitHub", base, { ...facts, ...bearer(token) }, send)("DELETE", "/installation/token"),
  });
}
export type GitHubApp = ReturnType<typeof githubApp>;

type Repository = { name: string; full_name: string };
const repositories = async (service: GitHub, owner: string): Promise<Choice[]> => {
  const found =
    (await orNone(service.all<Repository>(`/orgs/${part(owner)}/repos`))) ??
    (await service.all<Repository>(`/users/${part(owner)}/repos`));
  return found.map(({ name, full_name }) => ({ value: name, label: full_name }));
};

export const githubSync = syncing<GitHub, "github">("github", {
  place({ api, all }, { owner, repository, environment, visibility }) {
    const base = !repository
      ? `/orgs/${part(owner)}/actions/secrets`
      : environment
        ? `/repos/${part(owner)}/${part(repository)}/environments/${part(environment)}/secrets`
        : `/repos/${part(owner)}/${part(repository)}/actions/secrets`;
    type Key = { key_id: string; key: string };
    let key: Promise<Key> | undefined;
    return {
      read: async () =>
        (await all<Secret>(base, "secrets")).map(({ name, updated_at }) => ({ key: name, mark: updated_at })),
      apply: oneByOne({
        async write(name, value) {
          key ??= api<Key>("GET", `${base}/public-key`);
          const { key_id, key: publicKey } = await key;
          await api("PUT", `${base}/${name}`, {
            key_id,
            encrypted_value: sealedBox(Buffer.from(publicKey, "base64"), value).toString("base64"),
            ...(!repository && { visibility }),
          });
        },
        remove: ({ key }) => api("DELETE", `${base}/${key}`),
      }),
    };
  },
  choices: {
    async owner({ api, all }) {
      const orgs = await orNone(all<{ login: string }>("/user/orgs"));
      const me = orgs && (await orNone(api("GET", "/user")));
      if (orgs) return named([me?.login, ...orgs.map((org) => org.login)]);
      // An app sees the repositories it was installed for.
      const seen = await all<{ owner: { login: string } }>("/installation/repositories", "repositories");
      return named([...new Set(seen.map((r) => r.owner.login))]);
    },
    repository: (service, { owner = "" }) => repositories(service, owner),
    environment: async ({ all }, { owner = "", repository = "" }) =>
      named(
        (await all<{ name: string }>(`/repos/${part(owner)}/${part(repository)}/environments`, "environments")).map(
          ({ name }) => name,
        ),
      ),
  },
});
