import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, orNone, part, rest, slashless } from "../http";
import { oneByOne, pages, syncing, type There, valuesOf } from "../sync";

export function windmillConnection({ url, workspace, token }: ConnectionSettings<"windmill">, send: Fetch) {
  const api = rest("Windmill", `${slashless(url)}/api/w/${part(workspace)}`, bearer(token), send);
  return { api, check: async () => (await api("GET", "/users/whoami")).email as string };
}
type Windmill = ReturnType<typeof windmillConnection>;
type Variable = { path: string; is_oauth?: boolean; is_linked?: boolean };
const text = async (response: Response) => void (await response.text());

export const windmillSync = syncing<Windmill, "windmill">("windmill", {
  place({ api }, { folder }) {
    return {
      async read(wanted) {
        const start = `${folder}/`;
        const all = await pages<Variable, number>(async (page = 1) => {
          const items = await api<Variable[]>(
            "GET",
            `/variables/list?path_start=${part(start)}&per_page=1000&page=${page}`,
          );
          return { items, next: items.length === 1000 ? page + 1 : null };
        });
        const there = all
          .filter(({ path }) => path.startsWith(start) && !path.slice(start.length).includes("/"))
          .map(
            ({ path, is_oauth, is_linked }): There => ({
              key: path.slice(start.length),
              fixed: !!is_oauth || !!is_linked,
            }),
          );
        return valuesOf(there, wanted, ({ key }) =>
          orNone(api<string>("GET", `/variables/get_value/${folder}/${part(key)}`)),
        );
      },
      apply: oneByOne({
        write: (key, value, was) =>
          was
            ? api("POST", `/variables/update/${folder}/${part(key)}`, { value }, { read: text })
            : api(
                "POST",
                "/variables/create",
                { path: `${folder}/${key}`, value, is_secret: true, description: "" },
                { read: text },
              ),
        remove: ({ key }) => api("DELETE", `/variables/delete/${folder}/${part(key)}`, undefined, { read: text }),
      }),
    };
  },
});
