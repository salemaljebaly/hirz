import type { ConnectionSettings } from "@hirz/contracts";
import { type Fetch, orNone, part, rest, slashless } from "../http";
import { oneByOne, syncing } from "../sync";

export function rundeckConnection({ url, token }: ConnectionSettings<"rundeck">, send: Fetch) {
  const api = rest("Rundeck", `${slashless(url)}/api/41`, { "x-rundeck-auth-token": token }, send);
  return { api, check: async () => (await api("GET", "/user/info")).login as string };
}
type Rundeck = ReturnType<typeof rundeckConnection>;
type Entry = { type: string; name?: string; path: string; meta?: Record<string, string> };

export const rundeckSync = syncing<Rundeck, "rundeck">("rundeck", {
  place({ api }, { path }) {
    const base = `/storage/keys/${path.split("/").filter(Boolean).map(part).join("/")}`;
    const password = { headers: { "content-type": "application/x-rundeck-data-password" } };
    return {
      async read() {
        // A folder is there as long as something is in it.
        const found = await orNone(api<{ resources?: Entry[] }>("GET", base));
        return (found?.resources ?? [])
          .filter(({ type }) => type === "file")
          .map(({ name, path, meta = {} }) => ({
            key: name ?? path.split("/").at(-1)!,
            mark: meta["Rundeck-content-modify-time"],
            fixed: meta["Rundeck-data-type"] !== "password",
          }));
      },
      apply: oneByOne({
        write: (key, value, was) => api(was ? "PUT" : "POST", `${base}/${part(key)}`, value, password),
        remove: ({ key }) => api("DELETE", `${base}/${part(key)}`),
      }),
    };
  },
});
