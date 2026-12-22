import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, rest, slashless } from "../http";
import { type Choice, oneByOne, pages, syncing } from "../sync";

export function onaConnection({ url, token }: ConnectionSettings<"ona">, send: Fetch) {
  const api = rest("Ona", slashless(url), bearer(token), send);
  /** Everything is a call to a method, and reading is one too. */
  const call = <T = any>(method: string, body: object = {}) => api<T>("POST", `/gitpod.v1.${method}`, body);
  const all = <T>(method: string, field: string, body: object = {}) =>
    pages<T, string>(async (token) => {
      const answer = await call(method, { ...body, pagination: { pageSize: 100, ...(token && { token }) } });
      return { items: answer[field] ?? [], next: answer.pagination?.nextToken };
    });
  return {
    call,
    all,
    check: async () => (await call("IdentityService/GetAuthenticatedIdentity")).subject.id as string,
  };
}
type Ona = ReturnType<typeof onaConnection>;
type Secret = { id: string; name: string; environmentVariable?: boolean; updatedAt: string };

export const onaSync = syncing<Ona, "ona">("ona", {
  place({ call, all }, { project }) {
    const scope = { projectId: project };
    return {
      read: async () =>
        (await all<Secret>("SecretService/ListSecrets", "secrets", { filter: { scope } }))
          .filter(({ environmentVariable }) => environmentVariable)
          .map(({ id, name, updatedAt }) => ({ key: name, ref: id, mark: updatedAt })),
      apply: oneByOne({
        write: (name, value, was) =>
          was
            ? call("SecretService/UpdateSecretValue", { secretId: was.ref, value })
            : call("SecretService/CreateSecret", { name, value, scope, environmentVariable: true }),
        remove: ({ ref }) => call("SecretService/DeleteSecret", { secretId: ref }),
      }),
    };
  },
  choices: {
    project: async ({ all }) =>
      (await all<{ id: string; metadata: { name: string } }>("ProjectService/ListProjects", "projects")).map(
        ({ id, metadata }): Choice => ({ value: id, label: metadata.name }),
      ),
  },
});
