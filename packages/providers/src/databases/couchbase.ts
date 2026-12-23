import type { ConnectionSettings } from "@hirz/contracts";
import { issuing } from "../credentials";
import { basic, type Fetch, orNone, part, rest, slashless, trusting } from "../http";
import { named } from "../sync";

export function couchbaseConnection({ url, user, password, ca }: ConnectionSettings<"couchbase">, send: Fetch) {
  const read = async (response: Response) => {
    const text = await response.text();
    return text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : text;
  };
  const call = rest("Couchbase", slashless(url), basic(user, password), trusting(send, ca));
  const api = <T = any>(method: string, path: string, body?: unknown) => call<T>(method, path, body, { read });
  return {
    api,
    async check() {
      // Asking who we are is allowed to nobody too.
      await api("GET", "/pools/default");
      return (await api("GET", "/whoami")).id as string;
    },
  };
}
type Couchbase = ReturnType<typeof couchbaseConnection>;

const reads = ["data_reader", "query_select"];
const writes = [...reads, "data_writer", "query_insert", "query_update", "query_delete"];
export const couchbaseDynamic = issuing<Couchbase, "couchbase">("couchbase", {
  issuer: ({ api }, { bucket, rights, roles }) => ({
    async issue({ name, password }) {
      const all = rights === "own" ? roles : (rights === "read" ? reads : writes).map((role) => `${role}[${bucket}]`);
      await api(
        "PUT",
        `/settings/rbac/users/local/${part(name)}`,
        new URLSearchParams({ name: "Hirz", password, roles: all.join(",") }),
      );
      return { fields: { username: name, password } };
    },
    remove: ({ name }) => orNone(api("DELETE", `/settings/rbac/users/local/${part(name)}`)),
  }),
  choices: {
    bucket: async ({ api }) => {
      const buckets = await api<{ name: string }[]>("GET", "/pools/default/buckets");
      return [{ value: "*", label: "*" }, ...named(buckets.map(({ name }) => name))];
    },
  },
});
