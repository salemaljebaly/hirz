import type { ConnectionSettings } from "@hirz/contracts";
import { editEnv, parse } from "@hirz/formats";
import { bearer, type Fetch, ProviderError, part, rest } from "../http";
import { type Choice, pages, syncing } from "../sync";

export function forgeConnection({ organization, token }: ConnectionSettings<"laravel-forge">, send: Fetch) {
  const headers = { ...bearer(token), accept: "application/vnd.api+json" };
  const api = rest("Laravel Forge", `https://forge.laravel.com/api/orgs/${part(organization)}`, headers, send);
  const all = (path: string): Promise<Choice[]> =>
    pages<{ id: string; attributes: { name: string } }, string>(async (cursor) => {
      const { data, meta } = await api("GET", `${path}?page[size]=100${cursor ? `&page[cursor]=${part(cursor)}` : ""}`);
      return { items: data, next: meta?.next_cursor };
    }).then((items) => items.map(({ id, attributes }) => ({ value: String(id), label: attributes.name })));
  return { api, all, check: async () => (await api("GET", "")).data.attributes.name as string };
}
type Forge = ReturnType<typeof forgeConnection>;

export const forgeSync = syncing<Forge, "laravel-forge">("laravel-forge", {
  place({ api }, { server, site }) {
    const at = `/servers/${part(server)}/sites/${part(site)}/environment`;
    let text = "";
    const load = async () => {
      const { data } = await api("GET", at);
      return (data.attributes?.content ?? "") as string;
    };
    return {
      async read() {
        text = await load();
        return parse(text, "env").map(({ name, value }) => ({ key: name, value }));
      },
      async apply(changes, done) {
        const next = editEnv(
          text,
          new Map(changes.map((change) => [change.key, change.kind === "write" ? change.value : undefined])),
        );
        await api("PUT", at, { environment: next });
        // Forge writes the file on the server a little later.
        for (let i = 0; i < 20; i++) {
          if ((await load()).trim() === next.trim()) {
            for (const { key } of changes) done(key);
            return;
          }
          await new Promise((go) => setTimeout(go, 1000));
        }
        throw new ProviderError("Laravel Forge", 0, "no_answer", "Laravel Forge did not write the file in time.");
      },
    };
  },
  choices: {
    server: ({ all }) => all("/servers"),
    site: ({ all }, { server = "" }) => all(`/servers/${part(server)}/sites`),
  },
});
