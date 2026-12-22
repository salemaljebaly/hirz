import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, part, rest, slashless } from "../http";
import { type Choice, oneByOne, syncing } from "../sync";

export function coolifyConnection({ url, token }: ConnectionSettings<"coolify">, send: Fetch) {
  const api = rest("Coolify", `${slashless(url)}/api/v1`, bearer(token), send);
  return { api, check: async () => (await api("GET", "/teams/current")).name as string };
}
type Coolify = ReturnType<typeof coolifyConnection>;
type Variable = {
  uuid: string;
  key: string;
  value?: string | null;
  is_preview?: boolean;
  is_coolify?: boolean;
};

export const coolifySync = syncing<Coolify, "coolify">("coolify", {
  place({ api }, { type, resource, deployment }) {
    const base = `/${type}/${part(resource)}/envs`;
    const preview = deployment === "preview";
    return {
      read: async () =>
        (await api<Variable[]>("GET", base))
          .filter((one) => !!one.is_preview === preview)
          .map(({ uuid, key, value, is_coolify }) => ({
            key,
            ref: uuid,
            value: value ?? undefined,
            fixed: !!is_coolify,
          })),
      apply: oneByOne({
        write: (key, value, was) =>
          api(was ? "PATCH" : "POST", base, {
            key,
            value,
            is_preview: preview,
            // Or Coolify looks for other variables in it.
            is_literal: true,
            is_multiline: value.includes("\n"),
          }),
        remove: ({ ref }) => api("DELETE", `${base}/${part(ref!)}`),
      }),
    };
  },
  choices: {
    resource: async ({ api }, { type = "applications" }) =>
      (await api<{ uuid: string; name: string }[]>("GET", `/${type}`)).map(
        ({ uuid, name }): Choice => ({ value: uuid, label: name }),
      ),
  },
});
