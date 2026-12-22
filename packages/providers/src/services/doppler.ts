import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, rest } from "../http";
import { pages } from "../sync";

export function dopplerConnection({ token }: ConnectionSettings<"doppler">, send: Fetch) {
  const api = rest("Doppler", "https://api.doppler.com", bearer(token), send);
  return {
    api,
    /** Every row of a list, whatever its length. `path` already has a question mark. */
    everyPage: <T>(path: string, field: string) =>
      pages<T, number>(async (page = 1) => {
        const answer = await api<Record<string, T[]>>("GET", `${path}&page=${page}&per_page=100`);
        const items = answer[field] ?? [];
        return { items, next: items.length === 100 ? page + 1 : undefined };
      }),
    async check() {
      const { workplace, name } = await api<{ workplace: { name: string }; name: string }>("GET", "/v3/me");
      return `${name} (${workplace.name})`;
    },
  };
}
export type Doppler = ReturnType<typeof dopplerConnection>;
