import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, graphql, part, rest } from "../http";
import { named, syncing } from "../sync";

export function flyConnection({ token }: ConnectionSettings<"flyio">, send: Fetch) {
  // Tokens with fine rights have a scheme of their own.
  const headers = token.startsWith("FlyV1 ")
    ? { authorization: token }
    : /^fm\d_/.test(token)
      ? { authorization: `FlyV1 ${token}` }
      : bearer(token);
  const old = graphql("Fly.io", rest("Fly.io", "https://api.fly.io/graphql", headers, send));
  const apps = async () => {
    const { apps } = await old("query { apps(first: 500) { nodes { name } } }");
    return (apps.nodes as { name: string }[]).map(({ name }) => name);
  };
  return {
    api: rest("Fly.io", "https://api.machines.dev/v1", headers, send),
    apps,
    check: async () => (await apps())[0] ?? "Fly.io",
  };
}
type Fly = ReturnType<typeof flyConnection>;

export const flySync = syncing<Fly, "flyio">("flyio", {
  place({ api }, { app }) {
    const base = `/apps/${part(app)}/secrets`;
    return {
      read: async () => {
        const { secrets } = await api<{ secrets: { name: string; digest: string }[] }>("GET", base);
        return secrets.map(({ name, digest }) => ({ key: name, mark: digest }));
      },
      async apply(changes, done) {
        const values = changes.map((c) => [c.key, c.kind === "write" ? c.value : null]);
        await api("POST", base, { values: Object.fromEntries(values) });
        for (const { key } of changes) done(key);
      },
    };
  },
  choices: { app: async ({ apps }) => named(await apps()) },
});
