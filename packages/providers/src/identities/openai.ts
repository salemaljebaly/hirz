import type { ConnectionSettings } from "@hirz/contracts";
import { rotating } from "../credentials";
import { bearer, type Fetch, orNone, part, rest } from "../http";
import { type Choice, pages } from "../sync";

export function openaiConnection({ key }: ConnectionSettings<"openai-admin">, send: Fetch) {
  const as = (key: string) => rest("OpenAI", "https://api.openai.com/v1", bearer(key), send);
  const api = as(key);
  const all = <T extends { id: string }>(path: string) =>
    pages<T, string>(async (after = "") => {
      const { data, has_more } = await api<{ data: T[]; has_more: boolean }>(
        "GET",
        `/organization${path}?limit=100${after && `&after=${after}`}`,
      );
      return { items: data, next: has_more ? data.at(-1)?.id : null };
    });
  return {
    api,
    as,
    all,
    check: async () => {
      await api("GET", "/organization/projects?limit=1");
      return "OpenAI";
    },
  };
}
export type OpenAi = ReturnType<typeof openaiConnection>;

type Account = { id: string; name: string; api_key?: { id: string; value: string } };
export const openaiRotation = rotating<OpenAi, "openai-service-account">("openai-service-account", {
  rotor({ api, all, as }, { project }) {
    const at = `/projects/${part(project)}/service_accounts`;
    return {
      how: "keys",
      find: async (name) => (await all<Account>(at)).filter((one) => one.name === name).map(({ id }) => ({ id })),
      async make(name) {
        const { id, api_key } = await api<Account>("POST", `/organization${at}`, { name });
        return { fields: { apiKey: api_key!.value }, handle: { id } };
      },
      check: ({ apiKey = "" }) => as(apiKey)("GET", "/models"),
      remove: ({ id }) => orNone(api("DELETE", `/organization${at}/${part(String(id))}`)),
    };
  },
  choices: {
    project: async ({ all }) =>
      (await all<{ id: string; name: string }>("/projects")).map(
        ({ id, name }): Choice => ({ value: id, label: name }),
      ),
  },
});
