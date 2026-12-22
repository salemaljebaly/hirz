import type { ConnectionSettings } from "@hirz/contracts";
import { type Fetch, part, rest } from "../http";
import { oneByOne, pages, syncing } from "../sync";

export function circleConnection({ token }: ConnectionSettings<"circleci">, send: Fetch) {
  const api = rest("CircleCI", "https://circleci.com/api/v2", { "circle-token": token }, send);
  const all = <T>(path: string) =>
    pages<T, string>(async (page) => {
      const answer = await api("GET", page ? `${path}?page-token=${part(page)}` : path);
      return { items: answer.items, next: answer.next_page_token };
    });
  return { api, all, check: async () => (await api("GET", "/me")).login as string };
}
type Circle = ReturnType<typeof circleConnection>;
type OfProject = { name: string; value: string; "created-at"?: string };
type OfContext = { variable: string; updated_at: string };

export const circleSync = syncing<Circle, "circleci">("circleci", {
  place({ api, all }, { project, context }) {
    if (context) {
      const base = `/context/${part(context)}/environment-variable`;
      return {
        read: async () =>
          (await all<OfContext>(base)).map(({ variable, updated_at }) => ({ key: variable, mark: updated_at })),
        apply: oneByOne({
          write: (key, value) => api("PUT", `${base}/${key}`, { value }),
          remove: ({ key }) => api("DELETE", `${base}/${key}`),
        }),
      };
    }
    const base = `/project/${project!.split("/").map(part).join("/")}/envvar`;
    return {
      // The value ends in its last four characters, and writing it again makes it new.
      read: async () =>
        (await all<OfProject>(base)).map(({ name, value, "created-at": at }) => ({
          key: name,
          mark: `${at ?? ""} ${value}`,
        })),
      apply: oneByOne({
        write: (name, value) => api("POST", base, { name, value }),
        remove: ({ key }) => api("DELETE", `${base}/${key}`),
      }),
    };
  },
});
