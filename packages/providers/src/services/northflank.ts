import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, part, rest } from "../http";
import { allAtOnce, type Choice, pages, syncing } from "../sync";

export function northflankConnection({ token }: ConnectionSettings<"northflank">, send: Fetch) {
  const api = rest("Northflank", "https://api.northflank.com/v1", bearer(token), send);
  const all = (path: string, field: string): Promise<Choice[]> =>
    pages<{ id: string; name: string }, string>(async (cursor) => {
      const answer = await api("GET", `${path}?per_page=100${cursor ? `&cursor=${part(cursor)}` : ""}`);
      return { items: answer.data[field], next: answer.pagination?.hasNextPage ? answer.pagination.cursor : null };
    }).then((items) => items.map(({ id, name }) => ({ value: id, label: name })));
  return { api, all, check: async () => (await all("/projects", "projects"))[0]?.label ?? "Northflank" };
}
type Northflank = ReturnType<typeof northflankConnection>;

export const northflankSync = syncing<Northflank, "northflank">("northflank", {
  place({ api }, { project, group }) {
    const base = `/projects/${part(project)}/secrets/${part(group)}`;
    let rest: Record<string, unknown> = {};
    return allAtOnce(
      async () => {
        const { data } = await api("GET", base);
        const { variables = {}, ...others } = data.secrets ?? {};
        rest = others;
        return Object.entries<string>(variables).map(([key, value]) => ({ key, value: String(value) }));
      },
      // Files and other parts of the group go back the way they came.
      (next) => api("PATCH", base, { secrets: { ...rest, variables: Object.fromEntries(next) } }),
    );
  },
  choices: {
    project: ({ all }) => all("/projects", "projects"),
    group: ({ all }, { project = "" }) => all(`/projects/${part(project)}/secrets`, "secrets"),
  },
});
