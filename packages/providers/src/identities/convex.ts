import type { ConnectionSettings } from "@hirz/contracts";
import { rotating } from "../credentials";
import { bearer, type Fetch, orNone, part, rest } from "../http";

export function convexTeamConnection({ token }: ConnectionSettings<"convex-team">, send: Fetch) {
  const api = rest("Convex", "https://api.convex.dev/v1", bearer(token), send);
  return { api, check: async () => String((await api("GET", "/token_details")).teamId ?? "Convex") };
}
type Convex = ReturnType<typeof convexTeamConnection>;

export const convexRotation = rotating<Convex, "convex-access-key">("convex-access-key", {
  rotor({ api }, { deployment, actions }) {
    const at = `/deployments/${part(deployment)}`;
    const find = async (name: string) => {
      const { items } = await api<{ items: { id: unknown; name: string }[] }>("GET", `${at}/list_deploy_keys`);
      return items.filter((one) => one.name === name).map(({ id }) => ({ id }));
    };
    return {
      how: "keys",
      find,
      async make(name) {
        const { deployKey } = await api("POST", `${at}/create_deploy_key`, {
          name,
          ...(actions.length && { allowedActions: actions }),
        });
        const [handle] = await find(name);
        return { fields: { key: deployKey }, handle: handle ?? {} };
      },
      remove: ({ id }) => orNone(api("POST", `${at}/delete_deploy_key`, { id })),
    };
  },
});
