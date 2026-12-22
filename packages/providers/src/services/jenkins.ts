import type { ConnectionSettings } from "@hirz/contracts";
import { basic, type Fetch, part, rest, slashless } from "../http";
import { oneByOne, syncing } from "../sync";

export function jenkinsConnection({ url, user, token }: ConnectionSettings<"jenkins">, send: Fetch) {
  const api = rest("Jenkins", slashless(url), basic(user, token), send);
  return { api, check: async () => (await api("GET", "/me/api/json?tree=id")).id as string };
}
type Jenkins = ReturnType<typeof jenkinsConnection>;
const xml = (text: string) => text.replace(/[<>&"'\r\n\t]/g, (char) => `&#${char.charCodeAt(0)};`);
const text = async (response: Response) => void (await response.text());

export const jenkinsSync = syncing<Jenkins, "jenkins">("jenkins", {
  place({ api }, { folder, domain }) {
    const jobs = folder
      ?.split("/")
      .filter(Boolean)
      .map((name) => `/job/${part(name)}`);
    const store = jobs ? `${jobs.join("")}/credentials/store/folder` : "/credentials/store/system";
    const base = `${store}/domain/${part(domain)}`;
    const send = (method: string, path: string, body?: string) =>
      api(method, base + path, body, { headers: { "content-type": "application/xml" }, read: text });
    const credential = (id: string, secret: string) =>
      `<org.jenkinsci.plugins.plaincredentials.impl.StringCredentialsImpl><scope>GLOBAL</scope><id>${xml(id)}</id>` +
      `<description>Kept in step by Hirz</description><secret>${xml(secret)}</secret>` +
      "</org.jenkinsci.plugins.plaincredentials.impl.StringCredentialsImpl>";
    type Entry = { id: string; typeName: string };
    return {
      read: async () =>
        (await api<{ credentials: Entry[] }>("GET", `${base}/api/json?tree=credentials[id,typeName]`)).credentials.map(
          ({ id, typeName }) => ({ key: id, fixed: typeName !== "Secret text" }),
        ),
      apply: oneByOne({
        write: (key, value, was) =>
          was
            ? send("POST", `/credential/${part(key)}/config.xml`, credential(key, value))
            : send("POST", "/createCredentials", credential(key, value)),
        remove: ({ key }) => send("DELETE", `/credential/${part(key)}/config.xml`),
      }),
    };
  },
});
