import type { ConnectionSettings } from "@hirz/contracts";
import { issuing } from "../credentials";
import { mongoRoles } from "../databases/mongodb";
import { basic, bearer, type Fetch, orNone, part, renewing, rest } from "../http";
import type { Choice } from "../sync";

export function atlasConnection({ clientId, clientSecret }: ConnectionSettings<"mongodb-atlas">, send: Fetch) {
  const base = "https://cloud.mongodb.com/api";
  const signIn = renewing(async () => {
    const form = new URLSearchParams({ grant_type: "client_credentials" });
    const answer = await rest("MongoDB Atlas", base, basic(clientId, clientSecret), send)("POST", "/oauth/token", form);
    return { token: answer.access_token as string, until: Date.now() + answer.expires_in * 1000 };
  });
  const headers = async () => ({
    ...bearer((await signIn()).token),
    accept: "application/vnd.atlas.2025-03-12+json",
    "content-type": "application/vnd.atlas.2025-03-12+json",
  });
  const api = rest("MongoDB Atlas", `${base}/atlas/v2`, headers, send);
  return { api, check: async () => (await signIn()) && clientId };
}
type Atlas = ReturnType<typeof atlasConnection>;

export const atlasDynamic = issuing<Atlas, "mongo-atlas">("mongo-atlas", {
  issuer({ api }, settings) {
    const at = `/groups/${part(settings.project)}/databaseUsers`;
    return {
      async issue({ name: username, password, until }) {
        await api("POST", at, {
          databaseName: "admin",
          username,
          password,
          roles: mongoRoles(settings).map(({ role, db }) => ({ roleName: role, databaseName: db })),
          scopes: settings.clusters.map((name) => ({ name, type: "CLUSTER" })),
          deleteAfterDate: until.toISOString(),
        });
        return { fields: { username, password, database: settings.database } };
      },
      renew: ({ name }, until) => api("PATCH", `${at}/admin/${part(name)}`, { deleteAfterDate: until.toISOString() }),
      remove: ({ name }) => orNone(api("DELETE", `${at}/admin/${part(name)}`)),
    };
  },
  choices: {
    project: async ({ api }) => {
      const { results } = await api("GET", "/groups?itemsPerPage=500");
      return results.map(({ id, name }: { id: string; name: string }): Choice => ({ value: id, label: name }));
    },
  },
});
