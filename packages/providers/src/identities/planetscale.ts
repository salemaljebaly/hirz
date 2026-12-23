import type { ConnectionSettings } from "@hirz/contracts";
import { issuing } from "../credentials";
import { type Fetch, orNone, part, rest } from "../http";
import { named, pages } from "../sync";

export function planetscaleConnection(settings: ConnectionSettings<"planetscale">, send: Fetch) {
  const { organization, tokenId, token } = settings;
  const base = `https://api.planetscale.com/v1/organizations/${part(organization)}`;
  const api = rest("PlanetScale", base, { authorization: `${tokenId}:${token}` }, send);
  const all = <T>(path: string) =>
    pages<T, number>(async (page = 1) => {
      const { data, next_page } = await api("GET", `${path}?page=${page}&per_page=100`);
      return { items: data, next: next_page };
    });
  return { api, all, check: async () => (await api("GET", "")).name as string };
}
type PlanetScale = ReturnType<typeof planetscaleConnection>;

export const planetscaleDynamic = issuing<PlanetScale, "planetscale">("planetscale", {
  issuer({ api, all }, { database, branch, role }) {
    const at = `/databases/${part(database)}/branches/${part(branch)}/passwords`;
    return {
      async issue({ name, until }) {
        const ttl = Math.ceil((until.getTime() - Date.now()) / 1000);
        const made = await api("POST", at, { name, role, ttl });
        const { username, plain_text: password, access_host_url: host } = made;
        const url = `mysql://${username}:${password}@${host}/${database}?ssl={"rejectUnauthorized":true}`;
        return {
          fields: { url, host, username, password, database },
          handle: { id: made.id },
          ...(made.expires_at && { until: new Date(made.expires_at) }),
        };
      },
      async remove({ name, handle }) {
        const found = handle
          ? [handle]
          : ((await orNone(all<{ id: string; name: string }>(at))) ?? []).filter((one) => one.name === name);
        for (const { id } of found) await orNone(api("DELETE", `${at}/${part(String(id))}`));
      },
    };
  },
  choices: {
    database: async ({ all }) => named((await all<{ name: string }>("/databases")).map(({ name }) => name)),
    branch: async ({ all }, { database = "" }) =>
      named((await all<{ name: string }>(`/databases/${part(database)}/branches`)).map(({ name }) => name)),
  },
});
