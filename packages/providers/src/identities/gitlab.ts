import { type Keys, rotating } from "../credentials";
import { orNone, part } from "../http";
import type { gitlabConnection } from "../services/gitlab";
import type { Choice } from "../sync";

type GitLab = ReturnType<typeof gitlabConnection>;
type Token = { id: number; name: string; token: string; active?: boolean; revoked?: boolean };
/** GitLab wants an end, and a year is the longest it allows. */
const lastDay = () => new Date(Date.now() + 364 * 86_400_000).toISOString().slice(0, 10);
const tokens = ({ api, all, signIn }: GitLab, at: string, more: object): Keys => ({
  how: "keys",
  find: async (name) =>
    (await all<Token>(at)).filter((one) => one.name === name && !one.revoked).map(({ id }) => ({ id })),
  async make(name) {
    const { id, token } = await api<Token>("POST", at, { name, expires_at: lastDay(), ...more });
    return { fields: { token }, handle: { id } };
  },
  check: ({ token = "" }) => signIn(token),
  remove: ({ id }) => orNone(api("DELETE", `${at}/${part(String(id))}`)),
});
const groups = async ({ all }: GitLab) =>
  (await all<{ id: number; full_path: string }>("/groups?min_access_level=50")).map(
    ({ id, full_path }): Choice => ({ value: String(id), label: full_path }),
  );
const levels = { guest: 10, reporter: 20, developer: 30, maintainer: 40, owner: 50 };
export const gitlabGroupRotation = rotating<GitLab, "gitlab-group-access-token">("gitlab-group-access-token", {
  rotor: (service, { group, scopes, role }) =>
    tokens(service, `/groups/${part(group)}/access_tokens`, { scopes, access_level: levels[role] }),
  choices: { group: groups },
});
export const gitlabAccountRotation = rotating<GitLab, "gitlab-service-account-token">("gitlab-service-account-token", {
  rotor: (service, { group, account, scopes }) =>
    tokens(service, `/groups/${part(group)}/service_accounts/${part(account)}/personal_access_tokens`, { scopes }),
  choices: {
    group: groups,
    account: async ({ all }, { group = "" }) =>
      (await all<{ id: number; username: string }>(`/groups/${part(group)}/service_accounts`)).map(
        ({ id, username }): Choice => ({ value: String(id), label: username }),
      ),
  },
});
