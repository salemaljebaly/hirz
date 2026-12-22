import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, part, rest } from "../http";
import { type Choice, named, oneByOne, pages, syncing } from "../sync";

export function vercelConnection({ token, team }: ConnectionSettings<"vercel">, send: Fetch) {
  const api = rest("Vercel", "https://api.vercel.com", bearer(token), send);
  const inTeam = (path: string) => (team ? `${path}${path.includes("?") ? "&" : "?"}teamId=${part(team)}` : path);
  return {
    api: <T = any>(method: string, path: string, body?: unknown) => api<T>(method, inTeam(path), body),
    check: async () => (await api("GET", "/v2/user")).user.username as string,
  };
}
type Vercel = ReturnType<typeof vercelConnection>;
type Variable = {
  id: string;
  key: string;
  type: string;
  target?: string | string[];
  customEnvironmentIds?: string[];
  gitBranch?: string | null;
  updatedAt?: number;
};
const usual = ["production", "preview", "development"];

export const vercelSync = syncing<Vercel, "vercel">("vercel", {
  place({ api }, { project, environment, branch }) {
    const at = `/projects/${part(project)}/env`;
    const own = usual.includes(environment);
    const targets = ({ target = [] }: Variable) => (Array.isArray(target) ? target : [target]);
    const here = (one: Variable) =>
      (one.gitBranch ?? "") === (branch ?? "") &&
      (own ? targets(one).includes(environment) : !!one.customEnvironmentIds?.includes(environment));
    /** A variable can count for several environments. The others keep it. */
    const others = (one: Variable) => ({
      target: targets(one).filter((name) => name !== environment),
      customEnvironmentIds: (one.customEnvironmentIds ?? []).filter((id) => id !== environment),
    });
    let seen = new Map<string, Variable>();
    const remove = (one: Variable) => {
      const rest = others(one);
      return rest.target.length || rest.customEnvironmentIds.length
        ? api("PATCH", `/v9${at}/${one.id}`, rest)
        : api("DELETE", `/v9${at}/${one.id}`);
    };
    return {
      async read() {
        const all = await pages<Variable, number>(async (until) => {
          const answer = await api("GET", `/v10${at}${until ? `?until=${until}` : ""}`);
          return Array.isArray(answer) ? { items: answer } : { items: answer.envs, next: answer.pagination?.next };
        });
        seen = new Map(all.filter(here).map((one) => [one.id, one]));
        return [...seen.values()].map(({ id, key, type, updatedAt }) => ({
          key,
          ref: id,
          mark: String(updatedAt),
          fixed: type === "system",
        }));
      },
      apply: oneByOne({
        async write(key, value, was) {
          const old = was && seen.get(was.ref!);
          const rest = old && others(old);
          // Values that only the build can read exist everywhere but in development.
          const type = environment === "development" ? "encrypted" : "sensitive";
          if (old && !rest!.target.length && !rest!.customEnvironmentIds.length)
            return api("PATCH", `/v9${at}/${old.id}`, { value });
          if (old) await remove(old);
          return api("POST", `/v10${at}`, {
            key,
            value,
            type,
            ...(own ? { target: [environment] } : { customEnvironmentIds: [environment] }),
            ...(branch && { gitBranch: branch }),
          });
        },
        remove: (was) => remove(seen.get(was.ref!)!),
      }),
    };
  },
  choices: {
    project: async ({ api }) =>
      (
        await pages<{ id: string; name: string }, string>(async (from) => {
          const answer = await api("GET", `/v10/projects?limit=100${from ? `&from=${from}` : ""}`);
          return { items: answer.projects ?? answer, next: answer.pagination?.next };
        })
      ).map(({ id, name }): Choice => ({ value: id, label: name })),
    async environment({ api }, { project = "" }) {
      const { environments } = await api("GET", `/v9/projects/${part(project)}/custom-environments`);
      const own = environments.map((one: { id: string; slug: string }) => ({ value: one.id, label: one.slug }));
      return [...named(usual), ...own];
    },
  },
});
