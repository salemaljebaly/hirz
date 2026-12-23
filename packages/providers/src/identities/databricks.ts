import { rotating } from "../credentials";
import { orNone, part } from "../http";
import type { databricksConnection } from "../services/databricks";
import type { Choice } from "../sync";

type Databricks = ReturnType<typeof databricksConnection>;
export const databricksRotation = rotating<Databricks, "databricks-service-principal-secret">(
  "databricks-service-principal-secret",
  {
    rotor(service, { principal }) {
      const { api } = service;
      const at = `/accounts/servicePrincipals/${part(principal)}/credentials/secrets`;
      const all = async () =>
        ((await api<{ secrets?: { id: string }[] }>("GET", at)).secrets ?? []).map(({ id }) => id);
      return {
        how: "keys",
        all,
        find: async (_, before) => (await all()).filter((id) => !before.includes(id)).map((id) => ({ id })),
        async make() {
          const { applicationId } = await api("GET", `/preview/scim/v2/ServicePrincipals/${part(principal)}`);
          const { id, secret } = await api("POST", at, {});
          return { fields: { clientId: applicationId, clientSecret: secret }, handle: { id } };
        },
        check: ({ clientId = "", clientSecret = "" }) => service.signIn(clientId, clientSecret),
        remove: ({ id }) => orNone(api("DELETE", `${at}/${part(String(id))}`)),
      };
    },
    choices: {
      principal: async ({ api }) => {
        const { Resources = [] } = await api("GET", "/preview/scim/v2/ServicePrincipals?count=500");
        return Resources.map(
          (one: any): Choice => ({ value: String(one.id), label: one.displayName ?? one.applicationId }),
        );
      },
    },
  },
);
