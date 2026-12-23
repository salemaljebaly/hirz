import type { ConnectionSettings } from "@hirz/contracts";
import { rotating } from "../credentials";
import { type Fetch, orNone, part, rest, slashless } from "../http";

export function dbtConnection({ url, account, token }: ConnectionSettings<"dbt">, send: Fetch) {
  const as = (token: string) =>
    rest("dbt", `${slashless(url)}/api/v3/accounts/${part(account)}`, { authorization: `Token ${token}` }, send);
  const api = as(token);
  return { api, as, account: Number(account), check: async () => (await api("GET", "/")).data.name as string };
}
type Dbt = ReturnType<typeof dbtConnection>;

type Token = { id: number; name: string; state: number; token_string?: string };
export const dbtRotation = rotating<Dbt, "dbt-service-token">("dbt-service-token", {
  rotor: ({ api, account }, { permissions }) => ({
    how: "keys",
    async find(name) {
      const { data } = await api<{ data: Token[] }>("GET", "/service-tokens/?limit=100&order_by=-id");
      return data.filter((one) => one.name === name && one.state === 1).map(({ id }) => ({ id }));
    },
    async make(name) {
      const { data } = await api<{ data: Token }>("POST", "/service-tokens/", { account_id: account, state: 1, name });
      const rights = permissions.map((text) => {
        const [permission_set, project] = text.split("@");
        return {
          account_id: account,
          service_token_id: data.id,
          permission_set,
          all_projects: !project,
          ...(project && { project_id: Number(project) }),
          state: 1,
        };
      });
      await api("POST", `/service-tokens/${data.id}/permissions/`, rights);
      return { fields: { token: data.token_string! }, handle: { id: data.id } };
    },
    remove: ({ id }) => orNone(api("DELETE", `/service-tokens/${part(String(id))}/`)),
  }),
});
