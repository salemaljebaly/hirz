import type { ConnectionSettings } from "@hirz/contracts";
import { issuing } from "../credentials";
import { basic, type Fetch, orNone, part, rest, slashless, trusting } from "../http";

export function elasticConnection(settings: ConnectionSettings<"elasticsearch">, send: Fetch) {
  const url = slashless(settings.url);
  const api = rest("Elasticsearch", url, basic(settings.user, settings.password), trusting(send, settings.ca));
  return { url, api, check: async () => (await api("GET", "/_security/_authenticate")).username as string };
}
type Elastic = ReturnType<typeof elasticConnection>;

export const elasticDynamic = issuing<Elastic, "elastic-search">("elastic-search", {
  issuer: ({ api, url }, { indices, rights, roles }) => ({
    async issue({ name, password, until }) {
      const own = rights === "own";
      const privileges = ["read", "view_index_metadata", ...(rights === "write" ? ["write", "create_index"] : [])];
      const metadata = { madeBy: "hirz", until: until.toISOString() };
      if (!own)
        await api("PUT", `/_security/role/${part(name)}`, { indices: [{ names: indices, privileges }], metadata });
      await api("PUT", `/_security/user/${part(name)}`, { password, roles: own ? roles : [name], metadata });
      return { fields: { url, username: name, password } };
    },
    async remove({ name }) {
      await orNone(api("DELETE", `/_security/user/${part(name)}`));
      await orNone(api("DELETE", `/_security/role/${part(name)}`));
    },
  }),
});
