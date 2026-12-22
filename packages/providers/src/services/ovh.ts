import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, orNone, part, rest } from "../http";
import { allAtOnce, syncing } from "../sync";

export function ovhConnection({ region, okms, token }: ConnectionSettings<"ovh">, send: Fetch) {
  const api = rest("OVHcloud", `https://${region}.okms.ovh.net/api/${part(okms)}/v2`, bearer(token), send);
  return {
    api,
    async check() {
      await api("GET", "/secret");
      return okms;
    },
  };
}
type Ovh = ReturnType<typeof ovhConnection>;
type Answer = { version?: { data?: Record<string, unknown> }; metadata?: { currentVersion?: number } };

export const ovhSync = syncing<Ovh, "ovh">("ovh", {
  place({ api }, { path }) {
    const at = `/secret/${path.split("/").map(part).join("/")}`;
    let current: number | undefined;
    return allAtOnce(
      async () => {
        const found = await orNone(api<Answer>("GET", `${at}?includeData=true`));
        current = found && (found.metadata?.currentVersion ?? 0);
        return Object.entries(found?.version?.data ?? {}).map(([key, value]) => ({
          key,
          value: typeof value === "string" ? value : JSON.stringify(value),
        }));
      },
      (next) => {
        const version = { data: Object.fromEntries(next) };
        // Refused when somebody wrote in between.
        return current === undefined
          ? api("POST", "/secret", { path, version })
          : api("PUT", `${at}?cas=${current}`, { version });
      },
    );
  },
});
