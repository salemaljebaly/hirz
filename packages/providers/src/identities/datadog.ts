import type { ConnectionSettings } from "@hirz/contracts";
import { type Keys, rotating } from "../credentials";
import { type Fetch, orNone, part, rest } from "../http";
import type { Choice } from "../sync";

export function datadogConnection({ site, apiKey, applicationKey }: ConnectionSettings<"datadog">, send: Fetch) {
  const base = `https://api.${site}/api`;
  const as = (apiKey: string, applicationKey?: string) =>
    rest(
      "Datadog",
      base,
      { "dd-api-key": apiKey, ...(applicationKey && { "dd-application-key": applicationKey }) },
      send,
    );
  const api = as(apiKey, applicationKey);
  return {
    api,
    signIn: (key: string) => as(key)("GET", "/v1/validate"),
    check: async () => {
      await api("GET", "/v2/api_keys?page[size]=1");
      return site;
    },
  };
}
type Datadog = ReturnType<typeof datadogConnection>;
type Key = { id: string; attributes: { name: string; key?: string } };

const keys = ({ api }: Datadog, at: string, type: string, field: string, more: object = {}): Keys => ({
  how: "keys",
  async find(name) {
    const { data } = await api<{ data: Key[] }>("GET", `${at}?page[size]=100&filter=${part(name)}`);
    return data.filter(({ attributes }) => attributes.name === name).map(({ id }) => ({ id }));
  },
  async make(name) {
    const { data } = await api<{ data: Key }>("POST", at, { data: { type, attributes: { name, ...more } } });
    return { fields: { [field]: data.attributes.key! }, handle: { id: data.id } };
  },
  remove: ({ id }) => orNone(api("DELETE", `${at}/${part(String(id))}`)),
});
export const datadogRotation = rotating<Datadog, "datadog-api-key">("datadog-api-key", {
  rotor: (service) => ({
    ...keys(service, "/v2/api_keys", "api_keys", "apiKey"),
    check: ({ apiKey = "" }) => service.signIn(apiKey),
  }),
});
export const datadogApplicationRotation = rotating<Datadog, "datadog-application-key-secret">(
  "datadog-application-key-secret",
  {
    rotor: (service, { account, scopes }) =>
      keys(
        service,
        `/v2/service_accounts/${part(account)}/application_keys`,
        "application_keys",
        "applicationKey",
        scopes.length ? { scopes } : {},
      ),
    choices: {
      account: async ({ api }) => {
        const { data } = await api("GET", "/v2/users?page[size]=500&filter[status]=Active");
        return data
          .filter((one: any) => one.attributes.service_account)
          .map((one: any): Choice => ({ value: one.id, label: one.attributes.name || one.attributes.email }));
      },
    },
  },
);
