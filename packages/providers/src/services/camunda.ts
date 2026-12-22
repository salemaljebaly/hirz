import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, part, renewing, rest } from "../http";
import { type Choice, oneByOne, syncing } from "../sync";

export function camundaConnection({ clientId, clientSecret }: ConnectionSettings<"camunda">, send: Fetch) {
  const open = rest("Camunda", "https://login.cloud.camunda.io", {}, send);
  const signIn = renewing(async () => {
    const answer = await open("POST", "/oauth/token", {
      grant_type: "client_credentials",
      audience: "api.cloud.camunda.io",
      client_id: clientId,
      client_secret: clientSecret,
    });
    return { token: answer.access_token as string, until: Date.now() + answer.expires_in * 1000 };
  });
  const api = rest("Camunda", "https://api.cloud.camunda.io", async () => bearer((await signIn()).token), send);
  const clusters = () => api<{ uuid: string; name: string }[]>("GET", "/clusters");
  return { api, clusters, check: async () => (await clusters())[0]?.name ?? clientId };
}
type Camunda = ReturnType<typeof camundaConnection>;
const text = async (response: Response) => void (await response.text());

export const camundaSync = syncing<Camunda, "camunda">("camunda", {
  place({ api }, { cluster }) {
    const base = `/clusters/${part(cluster)}/secrets`;
    return {
      read: async () =>
        Object.entries(await api<Record<string, string>>("GET", base)).map(([key, value]) => ({ key, value })),
      apply: oneByOne({
        write: (key, value, was) =>
          was
            ? api("PUT", `${base}/${part(key)}`, { secretValue: value }, { read: text })
            : api("POST", base, { secretName: key, secretValue: value }, { read: text }),
        remove: ({ key }) => api("DELETE", `${base}/${part(key)}`, undefined, { read: text }),
      }),
    };
  },
  choices: {
    cluster: async ({ clusters }) => (await clusters()).map(({ uuid, name }): Choice => ({ value: uuid, label: name })),
  },
});
