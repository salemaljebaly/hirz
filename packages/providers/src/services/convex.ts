import type { ConnectionSettings } from "@hirz/contracts";
import { type Fetch, rest, slashless } from "../http";
import { syncing } from "../sync";

export function convexConnection({ url, key }: ConnectionSettings<"convex">, send: Fetch) {
  const api = rest("Convex", `${slashless(url)}/api/v1`, { authorization: `Convex ${key}` }, send);
  const list = async () =>
    (await api<{ environmentVariables: Record<string, string> }>("GET", "/list_environment_variables"))
      .environmentVariables;
  return {
    api,
    list,
    async check() {
      await list();
      return new URL(url).host;
    },
  };
}
type Convex = ReturnType<typeof convexConnection>;

export const convexSync = syncing<Convex, "convex">("convex", {
  place: ({ api, list }) => ({
    read: async () => Object.entries(await list()).map(([key, value]) => ({ key, value })),
    async apply(changes, done) {
      await api("POST", "/update_environment_variables", {
        changes: changes.map((one) => ({ name: one.key, value: one.kind === "write" ? one.value : null })),
      });
      for (const { key } of changes) done(key);
    },
  }),
});
