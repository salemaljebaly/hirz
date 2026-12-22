import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, part, rest } from "../http";
import { named, syncing } from "../sync";

export function herokuConnection({ token }: ConnectionSettings<"heroku">, send: Fetch) {
  const headers = { ...bearer(token), accept: "application/vnd.heroku+json; version=3" };
  const api = rest("Heroku", "https://api.heroku.com", headers, send);
  return { api, check: async () => (await api("GET", "/account")).email as string };
}
type Heroku = ReturnType<typeof herokuConnection>;

export const herokuSync = syncing<Heroku, "heroku">("heroku", {
  place({ api }, { app }) {
    const base = `/apps/${part(app)}/config-vars`;
    return {
      read: async () =>
        Object.entries(await api<Record<string, string>>("GET", base)).map(([key, value]) => ({ key, value })),
      // One request means one restart of the app, not one for each name.
      async apply(changes, done) {
        await api("PATCH", base, Object.fromEntries(changes.map((c) => [c.key, c.kind === "write" ? c.value : null])));
        for (const { key } of changes) done(key);
      },
    };
  },
  choices: {
    app: async ({ api }) => named((await api<{ name: string }[]>("GET", "/apps")).map(({ name }) => name).sort()),
  },
});
