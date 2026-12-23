import type { ConnectionSettings } from "@hirz/contracts";
import { rotating } from "../credentials";
import { bearer, type Fetch, orNone, ProviderError, part, renewing, rest, slashless } from "../http";
import type { Choice } from "../sync";

export function salesforceConnection(settings: ConnectionSettings<"salesforce">, send: Fetch) {
  const base = slashless(settings.url);
  const signInAs = async (client_id: string, client_secret: string) => {
    const form = new URLSearchParams({ grant_type: "client_credentials", client_id, client_secret });
    const answer = await rest("Salesforce", base, {}, send)("POST", "/services/oauth2/token", form);
    // It does not tell how long its tokens last. The shortest that can be set is a quarter of an hour.
    return { token: answer.access_token as string, until: Date.now() + 600_000 };
  };
  const signIn = renewing(() => signInAs(settings.clientId, settings.clientSecret));
  const api = rest("Salesforce", `${base}/services/data/v65.0`, async () => bearer((await signIn()).token), send);
  return { api, signIn: signInAs, check: async () => (await signIn()) && new URL(base).hostname };
}
type Salesforce = ReturnType<typeof salesforceConnection>;

type Consumer = { id: string; key: string; secret: string };
type Staged = { id: string; key: string; secret: string };
/**
 * An app has one consumer in use and room for one beside it. After the change
 * the old one is in that room and goes on working until it is deleted.
 */
export const salesforceRotation = rotating<Salesforce, "salesforce-oauth-credentials">("salesforce-oauth-credentials", {
  rotor({ api }, { app }) {
    const base = `/apps/oauth/credentials/${part(app)}`;
    const consumer = async () => {
      const { consumers = [] } = await api<{ consumers?: Consumer[] }>("GET", base);
      const [one] = consumers;
      if (!one) throw new ProviderError("Salesforce", 404, "no_consumer", "The app has no consumer key.");
      return { ...one, staged: `${base}/${part(one.id)}/staged` };
    };
    const beside = async (at: string) => {
      const answer = await orNone(api<Staged | Staged[] | undefined>("GET", at));
      return [answer ?? []].flat().filter(({ id }) => id);
    };
    return {
      how: "keys",
      all: async () => {
        const { key, staged } = await consumer();
        return [key, ...(await beside(staged)).map((one) => one.key)];
      },
      async find(_, before) {
        return (await beside((await consumer()).staged))
          .filter(({ key }) => !before.includes(key))
          .map(({ key }) => ({ key }));
      },
      async make() {
        const { staged } = await consumer();
        if ((await beside(staged)).length)
          throw new ProviderError(
            "Salesforce",
            409,
            "no_room",
            "The app has a second consumer already. Take it away first.",
          );
        const made = await api<Staged>("POST", staged, {});
        return { fields: { consumerKey: made.key, consumerSecret: made.secret }, handle: { key: made.key } };
      },
      async start({ key }) {
        const now = await consumer();
        if (now.key === key) return;
        const one = (await beside(now.staged)).find((other) => other.key === key);
        if (!one) throw new ProviderError("Salesforce", 404, "gone", "The new consumer is not there any more.");
        await api("PATCH", `${now.staged}/${part(one.id)}`, { command: "rotate" });
      },
      async remove({ key }) {
        const { staged } = await consumer();
        const one = (await beside(staged)).find((other) => other.key === key);
        if (one) await orNone(api("DELETE", `${staged}/${part(one.id)}`));
      },
    };
  },
  choices: {
    app: async ({ api }) => {
      const { apps = [] } = await api("GET", "/apps/oauth/usage");
      return apps.map(
        (one: any): Choice => ({ value: one.identifier ?? one.id, label: one.name ?? one.developerName }),
      );
    },
  },
});
