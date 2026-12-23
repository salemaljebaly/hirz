import type { ConnectionSettings } from "@hirz/contracts";
import { issuing, rotating } from "../credentials";
import { bearer, type Fetch, orNone, part, rest } from "../http";
import { pages } from "../sync";

export function openrouterConnection({ key }: ConnectionSettings<"openrouter">, send: Fetch) {
  const base = "https://openrouter.ai/api/v1";
  const api = rest("OpenRouter", base, bearer(key), send);
  type Key = { hash: string; name: string };
  const find = async (name: string) => {
    const all = await pages<Key, number>(async (offset = 0) => {
      const { data } = await api<{ data: Key[] }>("GET", `/keys?offset=${offset}&include_disabled=true`);
      return { items: data, next: data.length ? offset + data.length : null };
    });
    return all.filter((one) => one.name === name).map(({ hash }) => ({ hash }));
  };
  return {
    api,
    find,
    make: async (name: string, body: object) => {
      const { key, data } = await api("POST", "/keys", { name, ...body });
      return { fields: { apiKey: key as string }, handle: { hash: data.hash as string } };
    },
    remove: (hash: unknown) => orNone(api("DELETE", `/keys/${part(String(hash))}`)),
    signIn: (key: string) => rest("OpenRouter", base, bearer(key), send)("GET", "/key"),
    // A list of keys is something that only a management key gets.
    check: async () => (await api("GET", "/keys")) && "OpenRouter",
  };
}
type OpenRouter = ReturnType<typeof openrouterConnection>;

export const openrouterDynamic = issuing<OpenRouter, "openrouter">("openrouter", {
  issuer: ({ make, find, remove }, { limit }) => ({
    issue: ({ name, until }) => make(name, { expires_at: until.toISOString(), ...(limit && { limit }) }),
    async remove({ name, handle }) {
      for (const { hash } of handle ? [handle] : await find(name)) await remove(hash);
    },
  }),
});
export const openrouterRotation = rotating<OpenRouter, "openrouter-api-key">("openrouter-api-key", {
  rotor: ({ make, find, remove, signIn }, { limit }) => ({
    how: "keys",
    find,
    make: (name) => make(name, limit ? { limit } : {}),
    check: ({ apiKey = "" }) => signIn(apiKey),
    remove: ({ hash }) => remove(hash),
  }),
});
