import type { ConnectionSettings } from "@hirz/contracts";
import { issuing } from "../credentials";
import { bearer, type Fetch, ProviderError, rest, slashless, trusting } from "../http";
import { named } from "../sync";

export function milvusConnection(settings: ConnectionSettings<"milvus">, send: Fetch) {
  const { user, password, ca } = settings;
  const url = slashless(settings.url);
  const call = rest("Milvus", `${url}/v2/vectordb`, bearer(`${user}:${password}`), trusting(send, ca));
  /** It says 200 to everything and puts its answer inside. */
  const api = async <T = any>(path: string, body: object = {}): Promise<T> => {
    const { code, message = "", data } = await call("POST", path, body);
    if (code === 0 || code === 200) return data;
    const denied = code === 1800 || /auth/i.test(message);
    const why = denied ? "it does not accept the credential" : String(message).split("\n")[0]!.slice(0, 300);
    throw new ProviderError("Milvus", denied ? 401 : 400, String(code), `Milvus refused: ${why}.`);
  };
  const users = () => api<string[]>("/users/list");
  return {
    api,
    url,
    users,
    async check() {
      if (!(await users()).includes(user))
        throw new ProviderError("Milvus", 400, "open", "Milvus lets everybody in. Turn on its authorization first.");
      return user;
    },
  };
}
type Milvus = ReturnType<typeof milvusConnection>;

export const milvusDynamic = issuing<Milvus, "milvus">("milvus", {
  issuer: ({ api, url, users }, { roles }) => ({
    async issue({ name, password }) {
      await api("/users/create", { userName: name, password });
      for (const roleName of roles) await api("/users/grant_role", { userName: name, roleName });
      return { fields: { url, username: name, password, token: `${name}:${password}` } };
    },
    async remove({ name }) {
      if ((await users()).includes(name)) await api("/users/drop", { userName: name });
    },
  }),
  choices: { roles: async ({ api }) => named(await api<string[]>("/roles/list")) },
});
