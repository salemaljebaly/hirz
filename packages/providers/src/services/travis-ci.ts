import type { ConnectionSettings } from "@hirz/contracts";
import { type Fetch, part, rest } from "../http";
import { named, oneByOne, pages, syncing } from "../sync";

export function travisConnection({ token }: ConnectionSettings<"travis-ci">, send: Fetch) {
  const headers = { "travis-api-version": "3", authorization: `token ${token}` };
  const api = rest("Travis CI", "https://api.travis-ci.com", headers, send);
  return { api, check: async () => (await api("GET", "/user")).login as string };
}
type Travis = ReturnType<typeof travisConnection>;
type Variable = { id: string; name: string; branch: string | null };
/** Travis pastes the value into a shell script. */
const shell = (value: string) => (/^[\w./:@%+,=-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`);

export const travisSync = syncing<Travis, "travis-ci">("travis-ci", {
  place({ api }, { repository, branch }) {
    const repo = `/repo/${part(repository)}`;
    return {
      read: async () =>
        (await api<{ env_vars: Variable[] }>("GET", `${repo}/env_vars`)).env_vars
          .filter((one) => (one.branch ?? undefined) === branch)
          .map(({ id, name }) => ({ key: name, ref: id })),
      apply: oneByOne({
        write: (name, value, was) =>
          was
            ? api("PATCH", `${repo}/env_var/${was.ref}`, { "env_var.value": shell(value), "env_var.public": false })
            : api("POST", `${repo}/env_vars`, {
                "env_var.name": name,
                "env_var.value": shell(value),
                "env_var.public": false,
                ...(branch && { "env_var.branch": branch }),
              }),
        remove: ({ ref }) => api("DELETE", `${repo}/env_var/${ref}`),
      }),
    };
  },
  choices: {
    repository: async ({ api }) =>
      named(
        await pages<string, number>(async (offset = 0) => {
          const { repositories } = await api("GET", `/repos?repository.active=true&limit=100&offset=${offset}`);
          const items = repositories.map(({ slug }: { slug: string }) => slug);
          return { items, next: items.length === 100 ? offset + 100 : null };
        }),
      ),
  },
});
