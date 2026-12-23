import type { ConnectionSettings } from "@hirz/contracts";
import { rotating } from "../credentials";
import { basic, type Fetch, ProviderError, rest, slashless, trusting } from "../http";
import { named } from "../sync";

type Account = { "@odata.id": string; UserName: string };
export function iloConnection({ url, user, password, ca }: ConnectionSettings<"hp-ilo">, send: Fetch) {
  const as = (user: string, password: string) =>
    rest("HPE iLO", slashless(url), basic(user, password), trusting(send, ca));
  const api = as(user, password);
  /** Redfish gives a list of addresses, and each has to be asked. */
  const accounts = async () => {
    const { Members } = await api<{ Members: Pick<Account, "@odata.id">[] }>(
      "GET",
      "/redfish/v1/AccountService/Accounts/",
    );
    return Promise.all(Members.map((one) => api<Account>("GET", one["@odata.id"])));
  };
  const signIn = (user: string, password: string) => as(user, password)("GET", "/redfish/v1/Systems/");
  return { api, accounts, signIn, check: async () => (await signIn(user, password)) && user };
}
type Ilo = ReturnType<typeof iloConnection>;

export const iloRotation = rotating<Ilo, "hp-ilo-local-account">("hp-ilo-local-account", {
  // The longest that it takes is 39.
  password: { length: 32 },
  rotor: ({ api, accounts, signIn }) => ({
    how: "turns",
    async set(account, password) {
      const found = (await accounts()).find(({ UserName }) => UserName === account);
      if (!found) throw new ProviderError("HPE iLO", 404, "no_account", "HPE iLO has no such account.");
      await api("PATCH", found["@odata.id"], { Password: password });
    },
    check: signIn,
    fields: (username, password) => ({ username, password }),
  }),
  choices: { accounts: async ({ accounts }) => named((await accounts()).map(({ UserName }) => UserName)) },
});
